package ai.gamemind.model

import android.content.Context
import android.net.Uri
import android.os.StatFs
import com.arm.aichat.AiChat
import com.arm.aichat.InferenceEngine
import com.arm.aichat.gguf.GgufMetadataReader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * Imports a user-selected GGUF model into app-private storage and loads it.
 * The source URI is read once into a temporary file, validated there, and only
 * retained as the active model after the inference engine accepts it.
 */
class GameMindModelManager private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val loadMutex = Mutex()
    // Shared by model/projector loading and all inference calls through the native bridge.
    internal val engineOperationMutex = Mutex()

    @Volatile
    private var engine: InferenceEngine? = null
    @Volatile
    private var activeModelFile: File? = null

    // Read by the WebView bridge thread while imports run on Dispatchers.IO.
    @Volatile
    private var activeProjectorFile: File? = null

    // A failed native projector replacement makes the loaded projector state
    // uncertain; keep the previous file but never advertise it as ready.
    @Volatile
    private var projectorReady = false

    /**
     * Removes abandoned imports left by a process interruption while preserving
     * the model and projector currently referenced by this process.
     * Called only while loadMutex is held.
     */
    private fun cleanupAbandonedImports(directory: File) {
        // Canonical paths avoid treating the same active file as abandoned when
        // the directory or file path is represented through a different alias.
        val activeFiles = setOfNotNull(
            activeModelFile?.let { runCatching { it.canonicalPath }.getOrNull() },
            activeProjectorFile?.let { runCatching { it.canonicalPath }.getOrNull() }
        )
        directory.listFiles()?.forEach { file ->
            val isManagedImport = file.name.matches(Regex("(model|mmproj)-[A-Fa-f0-9-]+\\.gguf"))
            val canonicalPath = runCatching { file.canonicalPath }.getOrNull()
            if (isManagedImport && canonicalPath != null && canonicalPath !in activeFiles) {
                runCatching { file.delete() }
            }
        }
    }

    suspend fun loadFromUri(uri: Uri): InferenceEngine = loadMutex.withLock {
        withContext(Dispatchers.IO) {
            val modelsDirectory = File(appContext.filesDir, "models").apply {
                if (!exists() && !mkdirs()) error("تعذر إنشاء مجلد النماذج")
            }
            cleanupAbandonedImports(modelsDirectory)
            val modelFile = File(modelsDirectory, "model-" + UUID.randomUUID() + ".gguf")

            try {
                // Copy once first: document providers are not guaranteed to offer
                // repeatable streams, and metadata validation must inspect the exact
                // bytes that will subsequently be loaded by llama.cpp.
                val input = appContext.contentResolver.openInputStream(uri)
                    ?: error("تعذر فتح ملف النموذج المحدد")
                input.use { source ->
                    FileOutputStream(modelFile).use { output ->
                        val buffer = ByteArray(COPY_BUFFER_BYTES)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val count = source.read(buffer)
                            if (count < 0) break
                            if (count == 0) continue

                            val available = StatFs(modelsDirectory.absolutePath).availableBytes
                            if (available - count < MIN_FREE_BYTES) {
                                error("المساحة المتاحة غير كافية لاستيراد النموذج بأمان")
                            }
                            output.write(buffer, 0, count)
                        }
                        output.fd.sync()
                    }
                }

                if (modelFile.length() == 0L) {
                    error("ملف النموذج فارغ")
                }

                modelFile.inputStream().use { inputStream ->
                    GgufMetadataReader.create().readStructuredMetadata(inputStream)
                }

                val activeEngine = engine ?: withContext(Dispatchers.Default) {
                    AiChat.getInferenceEngine(appContext)
                }.also { engine = it }

                engineOperationMutex.withLock {
                    // Recover from a prior loaded model or a failed native load.
                    when (activeEngine.state.value) {
                        is InferenceEngine.State.ModelReady,
                        is InferenceEngine.State.Error -> activeEngine.cleanUp()
                        else -> Unit
                    }

                    // The native library initializes asynchronously.
                    val readyState = withTimeout(120_000) {
                        activeEngine.state.first { state ->
                            state is InferenceEngine.State.Initialized ||
                                state is InferenceEngine.State.Error
                        }
                    }
                    if (readyState is InferenceEngine.State.Error) throw readyState.exception

                    activeEngine.loadModel(modelFile.absolutePath)
                    activeModelFile?.takeIf { it != modelFile }?.delete()
                    activeModelFile = modelFile
                    // Loading a different text model invalidates the previous mmproj context.
                    activeProjectorFile?.delete()
                    activeProjectorFile = null
                    projectorReady = false
                    activeEngine
                }
            } catch (error: Exception) {
                modelFile.delete()
                throw error
            }
        }
    }

    /**
     * Imports and loads a separate mmproj GGUF while preserving the previous
     * projector file until the native engine confirms the replacement loaded.
     */
    suspend fun loadVisionProjectorFromUri(uri: Uri): File = loadMutex.withLock {
        withContext(Dispatchers.IO) {
            val activeEngine = engine ?: error("حمّل نموذج GGUF النصي أولاً")
            check(activeEngine.state.value is InferenceEngine.State.ModelReady) {
                "يجب أن يكون النموذج النصي محمّلاً وجاهزاً قبل إضافة mmproj"
            }
            val modelsDirectory = File(appContext.filesDir, "models").apply {
                if (!exists() && !mkdirs()) error("تعذر إنشاء مجلد النماذج")
            }
            cleanupAbandonedImports(modelsDirectory)
            val candidate = File(modelsDirectory, "mmproj-" + UUID.randomUUID() + ".gguf")
            try {
                val input = appContext.contentResolver.openInputStream(uri)
                    ?: error("تعذر فتح ملف mmproj المحدد")
                input.use { source ->
                    FileOutputStream(candidate).use { output ->
                        val buffer = ByteArray(COPY_BUFFER_BYTES)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val count = source.read(buffer)
                            if (count < 0) break
                            if (count == 0) continue
                            if (StatFs(modelsDirectory.absolutePath).availableBytes - count < MIN_FREE_BYTES) {
                                error("المساحة المتاحة غير كافية لاستيراد mmproj بأمان")
                            }
                            output.write(buffer, 0, count)
                        }
                        output.fd.sync()
                    }
                }
                require(candidate.length() > GGUF_MAGIC.size) { "ملف mmproj فارغ أو غير مكتمل" }
                candidate.inputStream().use { inputStream ->
                    val magic = ByteArray(GGUF_MAGIC.size)
                    require(inputStream.read(magic) == magic.size && magic.contentEquals(GGUF_MAGIC)) {
                        "الملف المحدد ليس ملف GGUF صالحاً"
                    }
                }
                engineOperationMutex.withLock {
                    // The text model may have changed while the projector file was being copied.
                    check(activeEngine.state.value is InferenceEngine.State.ModelReady) {
                        "يجب أن يكون النموذج النصي جاهزاً قبل تحميل mmproj"
                    }
                    // Fail closed before entering native code: if loading throws,
                    // the previous projector file remains on disk but is not reported ready.
                    projectorReady = false
                    activeEngine.loadVisionProjector(candidate.absolutePath)
                    activeProjectorFile?.takeIf { it != candidate }?.delete()
                    activeProjectorFile = candidate
                    projectorReady = true
                    candidate
                }
            } catch (error: Exception) {
                candidate.delete()
                throw error
            }
        }
    }

    fun currentVisionProjector(): File? =
        activeProjectorFile?.takeIf { projectorReady && it.exists() }

    fun currentEngine(): InferenceEngine? = engine

    // Do not destroy the process-wide native engine from Activity.onDestroy().
    // Android may recreate the Activity while the process and native engine remain alive.

    companion object {
        private const val COPY_BUFFER_BYTES = 1024 * 1024
        private const val MIN_FREE_BYTES = 256L * 1024L * 1024L
        private val GGUF_MAGIC = byteArrayOf(0x47, 0x47, 0x55, 0x46)

        @Volatile
        private var processInstance: GameMindModelManager? = null

        /**
         * The native llama.cpp engine is process-wide. Keep its manager process-wide too,
         * so Activity recreation cannot destroy the singleton while a new Activity reuses it.
         */
        fun getInstance(context: Context): GameMindModelManager =
            processInstance ?: synchronized(this) {
                processInstance ?: GameMindModelManager(context.applicationContext)
                    .also { processInstance = it }
            }
    }
}
