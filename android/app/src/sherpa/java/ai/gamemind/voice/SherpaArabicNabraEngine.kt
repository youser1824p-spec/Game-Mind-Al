package ai.gamemind.voice
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import org.json.JSONObject
import kotlin.math.max

/** Sherpa-ONNX v2.0.3 Kokoro runtime for the pinned Nabra MSA model. */
class SherpaArabicNabraEngine(context: Context) : ArabicTtsEngine {
    private val appContext = context.applicationContext
    private val engineMutex = Mutex()
    @Volatile private var tts: OfflineTts? = null
    @Volatile private var activeTrack: AudioTrack? = null
    @Volatile private var stopRequested = false

    override suspend fun speak(context: Context, text: String) = engineMutex.withLock {
        withContext(Dispatchers.IO) {
            require(text.isNotBlank() && text.length <= MAX_TEXT_CHARACTERS) { "نص النطق فارغ أو طويل جداً" }
            stopRequested = false
            val model = loadModel()
            val sentences = ArabicPiperPhonemizer.phonemize(appContext, text)
            require(sentences.isNotEmpty()) { "لم ينتج محرك التحويل جملاً صوتية" }
            for (phonemes in sentences) {
                currentCoroutineContext().ensureActive()
                if (stopRequested) break
                val audio = model.generateWithConfig(
                    text = "",
                    config = GenerationConfig(sid = NABRA_SPEAKER_ID, speed = NORMAL_SPEED, phonemeCodepoints = arrayOf(phonemes))
                )
                try {
                    if (stopRequested) break
                    require(audio.samples.isNotEmpty() && audio.sampleRate == EXPECTED_SAMPLE_RATE) {
                        "بيانات الصوت الناتجة لا تطابق إعداد Nabra المتوقع"
                    }
                    playSamples(audio.samples, audio.sampleRate)
                } finally {
                    // Generated speech samples are temporary; clear them even on stop or failure.
                    audio.samples.fill(0f)
                }
            }
        }
    }

    private suspend fun loadModel(): OfflineTts {
        tts?.let { return it }
        return synchronized(this) { tts } ?: run {
            val directory = File(appContext.filesDir, "voice-models/nabra-82m-msa-int8")
            val manifestFile = File(directory, "model-manifest.json")
            check(manifestFile.isFile) { "بيانات تثبيت Nabra غير مكتملة" }
            val manifest = JSONObject(manifestFile.readText())
            check(
                manifest.optBoolean("verified", false) &&
                    manifest.optString("id") == NABRA_PACKAGE_ID &&
                    manifest.optString("revision") == NABRA_REVISION
            ) {
                "حزمة Nabra لم تجتز التحقق من الإصدار والتثبيت"
            }
            val model = File(directory, "model.int8.onnx")
            val voices = File(directory, "voices.bin")
            val tokens = File(directory, "tokens.txt")
            check(model.isFile && voices.isFile && tokens.isFile) { "ثبّت حزمة Nabra أولاً من إعدادات الصوت" }
            val config = OfflineTtsConfig(
                model = OfflineTtsModelConfig(
                    kokoro = OfflineTtsKokoroModelConfig(
                        model = model.absolutePath, voices = voices.absolutePath,
                        tokens = tokens.absolutePath, lang = ARABIC_LANGUAGE
                    ),
                    numThreads = THREAD_COUNT, provider = "cpu"
                )
            )
            OfflineTts(config = config).also { created ->
                val modelLanguage = created.lang()
                check(modelLanguage.isBlank() || modelLanguage == ARABIC_LANGUAGE) {
                    "لغة نموذج Nabra غير متوقعة: $modelLanguage"
                }
                synchronized(this) {
                    if (tts == null) tts = created else created.release()
                    tts!!
                }
            }
        }
    }

    private fun playSamples(samples: FloatArray, sampleRate: Int) {
        val minimum = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0) { "تعذر تهيئة مخرج الصوت" }
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(max(minimum, PLAYBACK_BUFFER_BYTES))
            .setTransferMode(AudioTrack.MODE_STREAM).build()
        synchronized(this) { activeTrack = track }
        try {
            track.play()
            var offset = 0
            while (offset < samples.size && !stopRequested) {
                val count = minOf(PCM_CHUNK_SAMPLES, samples.size - offset)
                val pcm = ShortArray(count)
                try {
                    for (i in 0 until count) {
                        pcm[i] = (samples[offset + i].coerceIn(-1f, 1f) * Short.MAX_VALUE).toInt().toShort()
                    }
                    val written = track.write(pcm, 0, pcm.size, AudioTrack.WRITE_BLOCKING)
                    check(written > 0 || stopRequested) { "فشلت كتابة عينات الصوت" }
                    if (written > 0) offset += written
                } finally {
                    pcm.fill(0)
                }
            }
            while (!stopRequested && track.playbackHeadPosition < samples.size) Thread.sleep(12)
        } finally {
            runCatching { track.pause() }; runCatching { track.flush() }; track.release()
            synchronized(this) { if (activeTrack === track) activeTrack = null }
        }
    }

    override fun stop() {
        stopRequested = true
        synchronized(this) { activeTrack?.let { runCatching { it.pause() }; runCatching { it.flush() } } }
    }
    override fun close() {
        // Do not free the native TTS pointer while a non-cancellable JNI generation
        // call may still be in progress. Drop our reference; OfflineTts owns native
        // cleanup through its finalizer after the active request releases its reference.
        stop()
        tts = null
    }
    companion object {
        private const val NABRA_PACKAGE_ID = "nabra-82m-msa-int8"
        private const val NABRA_REVISION = "7fe12ea85baeb7a38c58d7c5370c87c95b16adb9"
        private const val ARABIC_LANGUAGE = "ar"
        private const val NABRA_SPEAKER_ID = 0
        private const val EXPECTED_SAMPLE_RATE = 24000
        private const val THREAD_COUNT = 2
        private const val NORMAL_SPEED = 1.0f
        private const val MAX_TEXT_CHARACTERS = 1200
        private const val PLAYBACK_BUFFER_BYTES = 32768
        private const val PCM_CHUNK_SAMPLES = 4096
    }
}
