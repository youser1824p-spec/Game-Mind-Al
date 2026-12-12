package ai.gamemind.ocr

import android.content.Context
import android.os.StatFs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

/**
 * Downloads only the pinned official PaddleOCR ONNX artifacts.
 *
 * URLs are fixed in code (no caller-supplied URL), HTTPS is mandatory, each
 * response is size-bounded, and the final file is accepted only after SHA-256
 * verification. Temporary files live beside the destination for atomic move.
 */
object ArabicOcrModelInstaller {
    data class InstalledModels(
        val detector: File,
        val recognizer: File,
        val configuration: File
    )

    private data class Artifact(
        val fileName: String,
        val url: String,
        val sha256: String,
        val maxBytes: Long
    )

    private val detector = Artifact(
        fileName = "ppocrv5_mobile_det.onnx",
        url = "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/df0bd9dee2bc627e80a2a1798ccab35a332e22d6/inference.onnx",
        sha256 = "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d",
        maxBytes = 6L * 1024L * 1024L
    )

    private val arabicRecognizer = Artifact(
        fileName = "arabic_ppocrv5_mobile_rec.onnx",
        url = "https://huggingface.co/PaddlePaddle/arabic_PP-OCRv5_mobile_rec_onnx/resolve/14aaedcd75825982689ecf5cd64ab33ee083215a/inference.onnx",
        sha256 = "799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110",
        maxBytes = 12L * 1024L * 1024L
    )

    // The SDK reads PostProcess.character_dict from this exact exported YAML.
    private val recognizerConfig = Artifact(
        fileName = "arabic_ppocrv5_mobile_rec_inference.yml",
        url = "https://huggingface.co/PaddlePaddle/arabic_PP-OCRv5_mobile_rec_onnx/resolve/14aaedcd75825982689ecf5cd64ab33ee083215a/inference.yml",
        sha256 = "21368419e6c016c31db55d316d59e11c128e1913e6e6fe10287084710043d3a6",
        maxBytes = 16L * 1024L
    )

    // In-process leases protect model files while a native OCR backend may
    // still have an initialized engine or an accepted recognition in flight.
    private val bundleLeaseLock = Any()
    private val bundleLeaseCounts = mutableMapOf<String, Int>()
    private var latestBundleDirectory: String? = null

    fun retain(models: InstalledModels) {
        synchronized(bundleLeaseLock) {
            val key = models.detector.parentFile.canonicalPath
            bundleLeaseCounts[key] = (bundleLeaseCounts[key] ?: 0) + 1
        }
    }

    fun release(models: InstalledModels) {
        synchronized(bundleLeaseLock) {
            val key = models.detector.parentFile.canonicalPath
            val count = bundleLeaseCounts[key] ?: return
            if (count <= 1) bundleLeaseCounts.remove(key)
            else bundleLeaseCounts[key] = count - 1
            cleanupUnusedBundlesLocked(models.detector.parentFile.parentFile)
        }
    }

    private fun cleanupUnusedBundlesLocked(root: File) {
        root.listFiles()?.forEach { directory ->
            if (!directory.isDirectory || !directory.name.startsWith("bundle-")) return@forEach
            val key = runCatching { directory.canonicalPath }.getOrNull() ?: return@forEach
            if (key == latestBundleDirectory || (bundleLeaseCounts[key] ?: 0) > 0) return@forEach
            // Cleanup is best-effort; never fail a valid installation or OCR close.
            runCatching { directory.deleteRecursively() }
        }
    }

    suspend fun install(
        context: Context,
        isCurrent: () -> Boolean = { true }
    ): InstalledModels = withContext(Dispatchers.IO) {
        suspend fun ensureCurrent() {
            currentCoroutineContext().ensureActive()
            check(isCurrent()) { "OCR model installation session is no longer current" }
        }
        ensureCurrent()
        // Keep each pinned model set in its own directory. Updating artifacts
        // one-by-one in a shared directory could leave a mixed bundle after a
        // process interruption between atomic file replacements.
        val bundleFingerprint = MessageDigest.getInstance("SHA-256")
            .digest(listOf(detector.sha256, arabicRecognizer.sha256, recognizerConfig.sha256)
                .joinToString(":").toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        val directory = File(
            context.applicationContext.filesDir,
            "ocr/paddle-arabic/bundle-$bundleFingerprint"
        ).apply {
            if (!exists() && !mkdirs()) error("تعذر إنشاء مجلد نماذج OCR")
        }

        val detectorFile = installArtifact(directory, detector, ::ensureCurrent)
        val recognizerFile = installArtifact(directory, arabicRecognizer, ::ensureCurrent)
        val configurationFile = installArtifact(directory, recognizerConfig, ::ensureCurrent)
        ensureCurrent()
        val installed = InstalledModels(
            detector = detectorFile,
            recognizer = recognizerFile,
            configuration = configurationFile
        )
        synchronized(bundleLeaseLock) {
            latestBundleDirectory = directory.canonicalPath
            cleanupUnusedBundlesLocked(File(context.applicationContext.filesDir, "ocr/paddle-arabic"))
        }
        installed
    }

    private suspend fun installArtifact(
        directory: File,
        artifact: Artifact,
        ensureCurrent: suspend () -> Unit
    ): File {
        ensureCurrent()
        val destination = File(directory, artifact.fileName)
        if (destination.isFile && destination.length() in 1L..artifact.maxBytes &&
            sha256(destination) == artifact.sha256
        ) {
            return destination
        }

        val temporary = File(directory, "${artifact.fileName}.${UUID.randomUUID()}.part")
        var connection: HttpsURLConnection? = null
        try {
            currentCoroutineContext().ensureActive()
            val url = URL(artifact.url)
            require(url.protocol.equals("https", ignoreCase = true)) {
                "تنزيل نماذج OCR يتطلب HTTPS"
            }

            connection = (url.openConnection() as? HttpsURLConnection)
                ?: error("اتصال HTTPS غير متاح")
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.instanceFollowRedirects = true
            connection.setRequestProperty("Accept", "application/octet-stream")
            connection.setRequestProperty("User-Agent", "Game-Mind-Al/Arabic-OCR")

            val status = connection.responseCode
            if (status != HttpURLConnection.HTTP_OK) {
                error("فشل تنزيل نموذج OCR (HTTP $status)")
            }
            if (!connection.url.protocol.equals("https", ignoreCase = true)) {
                error("تم رفض تحويل تنزيل غير آمن")
            }

            val announcedLength = connection.contentLengthLong
            if (announcedLength > artifact.maxBytes) {
                error("حجم نموذج OCR أكبر من الحد المسموح")
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var written = 0L
            val stat = StatFs(directory.absolutePath)
            if (stat.availableBytes < artifact.maxBytes + MIN_FREE_BYTES) {
                error("المساحة المتاحة غير كافية لتنزيل نموذج OCR")
            }

            connection.inputStream.use { input ->
                FileOutputStream(temporary).use { output ->
                    val buffer = ByteArray(BUFFER_BYTES)
                    while (true) {
                        ensureCurrent()
                        val count = input.read(buffer)
                        if (count < 0) break
                        if (count == 0) continue

                        written += count
                        if (written > artifact.maxBytes) {
                            error("تجاوز تنزيل نموذج OCR الحجم المحدد")
                        }
                        output.write(buffer, 0, count)
                        digest.update(buffer, 0, count)
                    }
                    output.fd.sync()
                }
            }

            if (written == 0L || (announcedLength >= 0L && written != announcedLength)) {
                error("اكتمل تنزيل نموذج OCR بحجم غير متوقع")
            }

            val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actualHash.equals(artifact.sha256, ignoreCase = true)) {
                error("فشل التحقق من سلامة نموذج OCR (SHA-256)")
            }

            ensureCurrent()
            Files.move(
                temporary.toPath(),
                destination.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE
            )
            return destination
        } catch (error: Exception) {
            temporary.delete()
            throw error
        } finally {
            connection?.disconnect()
        }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(BUFFER_BYTES)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (count > 0) digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private const val CONNECT_TIMEOUT_MS = 20_000
    private const val READ_TIMEOUT_MS = 120_000
    private const val BUFFER_BYTES = 64 * 1024
    private const val MIN_FREE_BYTES = 256L * 1024L * 1024L
}
