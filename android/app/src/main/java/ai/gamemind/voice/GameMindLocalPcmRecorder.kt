package ai.gamemind.voice

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Process
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Bounded, in-memory PCM capture primitive.
 *
 * The caller must obtain RECORD_AUDIO permission after an explicit user action
 * before calling start(). This class never requests permission, persists audio,
 * or accesses the network. stop() transfers a copy to the caller and clears its
 * internal sample buffer; cancel()/close() discard and clear it.
 */
class GameMindLocalPcmRecorder(context: Context) : AutoCloseable {
    private val appContext = context.applicationContext
    private val lock = Any()
    private val running = AtomicBoolean(false)
    private val closed = AtomicBoolean(false)

    @Volatile private var recorder: AudioRecord? = null
    @Volatile private var worker: Thread? = null
    @Volatile private var sampleCount = 0
    @Volatile private var captureFailure: String? = null
    private var samples = FloatArray(MAX_SAMPLES)

    fun start() = synchronized(lock) {
        check(!running.get() && worker == null) { "يوجد تسجيل صوتي قيد التشغيل" }
        check(!closed.get()) { "مسجل الصوت مغلق ولا يمكن إعادة استخدامه" }
        check(
            appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
        ) { "إذن الميكروفون غير ممنوح" }

        sampleCount = 0
        captureFailure = null
        samples.fill(0f)

        val minimumBytes = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        check(minimumBytes > 0) { "تعذر تجهيز مسجل الصوت على هذا الجهاز" }

        val audio = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(minimumBytes, READ_CHUNK_SAMPLES * 2) * 2
        )
        check(audio.state == AudioRecord.STATE_INITIALIZED) {
            audio.release()
            "تعذر تهيئة مسجل الصوت"
        }

        try {
            audio.startRecording()
            check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                "تعذر بدء التسجيل الصوتي"
            }
            recorder = audio
            running.set(true)
            worker = Thread({ readLoop(audio) }, "GameMind-PcmCapture").apply {
                isDaemon = true
                start()
            }
        } catch (error: Exception) {
            running.set(false)
            recorder = null
            runCatching { audio.stop() }
            audio.release()
            throw error
        }
    }

    /** Stops capture and returns mono Float32 PCM at 16 kHz, clearing internal data. */
    fun stop(): FloatArray = synchronized(lock) {
        check(worker != null) { "لا يوجد تسجيل صوتي نشط" }
        running.set(false)
        recorder?.let { audio ->
            // Stop unblocks AudioRecord.read(); release only after the worker has joined.
            runCatching { audio.stop() }
        }
        val thread = worker
        try {
            joinWorker(thread)
            captureFailure?.let { throw IllegalStateException(it) }
            check(sampleCount >= SAMPLE_RATE) { "التسجيل أقصر من ثانية واحدة" }
            samples.copyOf(sampleCount)
        } finally {
            releaseAndClear()
        }
    }

    /** Cancels capture and discards all captured samples. */
    fun cancel() = synchronized(lock) {
        running.set(false)
        recorder?.let { audio ->
            // Stop unblocks AudioRecord.read(); release only after the worker has joined.
            runCatching { audio.stop() }
        }
        val thread = worker
        try {
            joinWorker(thread)
        } finally {
            releaseAndClear()
        }
    }

    private fun joinWorker(thread: Thread?) {
        if (thread == null) return
        var interrupted = false
        while (thread.isAlive) {
            try {
                thread.join()
            } catch (_: InterruptedException) {
                interrupted = true
            }
        }
        if (interrupted) Thread.currentThread().interrupt()
    }

    private fun readLoop(audio: AudioRecord) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
        val chunk = ShortArray(READ_CHUNK_SAMPLES)
        try {
            while (running.get() && sampleCount < MAX_SAMPLES) {
                val remaining = MAX_SAMPLES - sampleCount
                val requested = minOf(chunk.size, remaining)
                val count = audio.read(chunk, 0, requested, AudioRecord.READ_BLOCKING)
                if (count < 0) {
                    if (running.get()) captureFailure = "حدث خطأ أثناء قراءة الصوت: $count"
                    break
                }
                if (count == 0) continue
                val offset = sampleCount
                for (index in 0 until count) {
                    samples[offset + index] = chunk[index] / PCM16_SCALE
                }
                sampleCount = offset + count
            }
        } catch (error: Exception) {
            if (running.get()) captureFailure = error.message ?: "تعذر التقاط الصوت"
        } finally {
            chunk.fill(0)
            running.set(false)
        }
    }

    private fun releaseAndClear() {
        samples.fill(0f)
        sampleCount = 0
        captureFailure = null
        worker = null
        recorder?.let { audio ->
            runCatching { audio.release() }
        }
        recorder = null
        running.set(false)
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) cancel()
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val MAX_DURATION_SECONDS = 20
        private const val MAX_SAMPLES = SAMPLE_RATE * MAX_DURATION_SECONDS
        private const val READ_CHUNK_SAMPLES = 2_048
        private const val PCM16_SCALE = 32768f
    }
}
