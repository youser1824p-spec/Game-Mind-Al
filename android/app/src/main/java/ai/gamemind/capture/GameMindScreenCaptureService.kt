package ai.gamemind.capture

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Binder
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.Display
import androidx.core.app.NotificationCompat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/**
 * User-consented, foreground screen capture.
 *
 * Frames are held only as the latest in-memory JPEG. This service does not save
 * screenshots to disk or upload them. The user must explicitly start projection
 * through Android's system consent dialog.
 */
class GameMindScreenCaptureService : Service() {
    inner class LocalBinder : Binder() {
        fun service(): GameMindScreenCaptureService = this@GameMindScreenCaptureService
    }

    private val binder = LocalBinder()
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var displayListenerRegistered = false
    private var captureWidth = 0
    private var captureHeight = 0
    private var captureDensity = 0

    private data class CapturedFrame(val jpeg: ByteArray, val capturedAtMs: Long)

    @Volatile
    private var latestFrame: CapturedFrame? = null

    // JPEG encoding is intentionally capped; consumers only need the newest frame.
    @Volatile
    private var lastFrameEncodeAtMs = 0L

    private val displayManager by lazy {
        getSystemService(DISPLAY_SERVICE) as DisplayManager
    }

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit

        override fun onDisplayChanged(displayId: Int) {
            if (displayId != Display.DEFAULT_DISPLAY || projection == null) return
            // Revoke permission for further gestures as soon as the display geometry changes.
            // A gesture already accepted by Android may finish; no replacement gesture is queued.
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            latestFrame = null
            lastFrameEncodeAtMs = 0L
            val metrics = readDisplayMetrics() ?: run {
                stopCapture()
                return
            }
            resizeCapture(metrics.widthPixels, metrics.heightPixels, metrics.densityDpi)
        }
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_CAPTURE) {
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            stopCapture()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf(startId)
            return START_NOT_STICKY
        }
        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val resultData = intent?.getParcelableExtraCompat<Intent>(EXTRA_RESULT_DATA)
        if (resultData == null || resultCode != Activity.RESULT_OK) {
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            stopCapture()
            stopSelf()
            return START_NOT_STICKY
        }

        createNotificationChannel()
        val stopIntent = Intent(this, GameMindScreenCaptureService::class.java).apply {
            action = ACTION_STOP_CAPTURE
        }
        val stopPendingIntent = PendingIntent.getForegroundService(
            this,
            4103,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Game Mind AI")
            .setContentText("مراقبة الشاشة والتحكم النشط بطلب منك")
            .addAction(android.R.drawable.ic_media_pause, "إيقاف التحكم", stopPendingIntent)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        try {
            startProjection(resultCode, resultData)
        } catch (_: Exception) {
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            stopCapture()
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun readDisplayMetrics(): DisplayMetrics? {
        val display = displayManager.getDisplay(Display.DEFAULT_DISPLAY) ?: return null
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        display.getRealMetrics(metrics)
        return metrics
    }

    private fun startProjection(resultCode: Int, resultData: Intent) {
        if (projection != null) return

        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val activeProjection = manager.getMediaProjection(resultCode, resultData)
            ?: throw IllegalStateException("تعذر بدء مشاركة الشاشة")
        projection = activeProjection
        activeProjection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                // Android revoked screen sharing; revoke native input before cleanup.
                ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
                projection = null
                stopCapture()
                stopSelf()
            }
        }, Handler(mainLooper))

        val metrics = readDisplayMetrics()
            ?: throw IllegalStateException("تعذر قراءة أبعاد الشاشة")
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        val density = metrics.densityDpi

        workerThread = HandlerThread("GameMindScreenCapture").also { it.start() }
        workerHandler = Handler(workerThread!!.looper)
        captureWidth = width
        captureHeight = height
        captureDensity = density
        imageReader = createImageReader(width, height)

        virtualDisplay = activeProjection.createVirtualDisplay(
            "GameMindScreen",
            width,
            height,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface,
            null,
            workerHandler
        )

        displayManager.registerDisplayListener(displayListener, workerHandler)
        displayListenerRegistered = true
    }

    /**
     * Display rotation changes the real display dimensions. Recreate the reader
     * and retarget the virtual display on the capture worker thread so the next
     * frame uses the new landscape/portrait dimensions rather than a stale buffer.
     */
    private fun resizeCapture(width: Int, height: Int, density: Int) {
        if (workerHandler == null || virtualDisplay == null) return
        val safeWidth = width.coerceAtLeast(1)
        val safeHeight = height.coerceAtLeast(1)
        if (safeWidth == captureWidth && safeHeight == captureHeight && density == captureDensity) {
            return
        }

        // Invalidate the old reader before any replacement work. If resize fails,
        // callbacks from the old surface must never republish mismatched geometry.
        latestFrame = null
        lastFrameEncodeAtMs = 0L
        val previous = imageReader
        imageReader = null
        val replacement = try {
            createImageReader(safeWidth, safeHeight)
        } catch (_: Exception) {
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            previous?.setOnImageAvailableListener(null, null)
            previous?.close()
            stopCapture()
            return
        }

        try {
            virtualDisplay?.resize(safeWidth, safeHeight, density)
            virtualDisplay?.setSurface(replacement.surface)
            imageReader = replacement
            captureWidth = safeWidth
            captureHeight = safeHeight
            captureDensity = density

            previous?.setOnImageAvailableListener(null, null)
            previous?.close()
        } catch (_: Exception) {
            ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            replacement.setOnImageAvailableListener(null, null)
            replacement.close()
            previous?.setOnImageAvailableListener(null, null)
            previous?.close()
            stopCapture()
        }
    }

    private fun createImageReader(width: Int, height: Int): ImageReader {
        return ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2).also { reader ->
            reader.setOnImageAvailableListener({ source ->
                // Ignore callbacks queued by an ImageReader that was replaced during rotation.
                if (source !== imageReader) return@setOnImageAvailableListener
                val image = source.acquireLatestImage() ?: return@setOnImageAvailableListener
                var padded: Bitmap? = null
                var frame: Bitmap? = null
                try {
                    val captureStartedAtMs = SystemClock.elapsedRealtime()
                    if (captureStartedAtMs - lastFrameEncodeAtMs < MIN_FRAME_INTERVAL_MS) {
                        return@setOnImageAvailableListener
                    }
                    val plane = image.planes.firstOrNull() ?: return@setOnImageAvailableListener
                    val buffer: ByteBuffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    if (pixelStride <= 0 || rowStride < pixelStride * width) return@setOnImageAvailableListener
                    val rowPadding = (rowStride - pixelStride * width) / pixelStride
                    val paddedBitmap = Bitmap.createBitmap(
                        width + rowPadding,
                        height,
                        Bitmap.Config.ARGB_8888
                    )
                    padded = paddedBitmap
                    buffer.rewind()
                    paddedBitmap.copyPixelsFromBuffer(buffer)
                    val croppedFrame = Bitmap.createBitmap(paddedBitmap, 0, 0, width, height)
                    frame = croppedFrame
                    val output = ByteArrayOutputStream()
                    croppedFrame.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, output)
                    // Re-check ownership before publishing; never resurrect a frame from an old reader.
                    if (source === imageReader) {
                        val capturedAtMs = SystemClock.elapsedRealtime()
                        synchronized(this@GameMindScreenCaptureService) {
                            latestFrame = CapturedFrame(output.toByteArray(), capturedAtMs)
                            lastFrameEncodeAtMs = capturedAtMs
                        }
                    }
                } catch (_: Exception) {
                    // A malformed/transient frame is ignored; the next frame may succeed.
                } finally {
                    frame?.takeIf { it !== padded }?.recycle()
                    padded?.recycle()
                    image.close()
                }
            }, workerHandler)
        }
    }

    /**
     * Returns an atomic snapshot so OCR can report the exact source frame timestamp.
     * A paused/stalled projection must not feed an old screen as if it were current.
     */
    fun latestFrameSnapshot(): Pair<String, Long>? {
        val frame = latestFrame ?: return null
        if (SystemClock.elapsedRealtime() - frame.capturedAtMs > MAX_FRAME_AGE_MS) {
            invalidateStaleFrame(frame)
            return null
        }
        return Base64.encodeToString(frame.jpeg, Base64.NO_WRAP) to frame.capturedAtMs
    }

    /**
     * Immutable-by-contract JPEG snapshot for native vision consumers.
     * The byte array is owned by the capture service and must not be modified.
     * This avoids a Base64 round-trip through the WebView for native OpenCV work.
     */
    data class NativeJpegFrameSnapshot internal constructor(
        val jpeg: ByteArray,
        val capturedAtMs: Long,
    )

    fun latestNativeJpegFrameSnapshot(): NativeJpegFrameSnapshot? {
        val frame = latestFrame ?: return null
        if (SystemClock.elapsedRealtime() - frame.capturedAtMs > MAX_FRAME_AGE_MS) {
            invalidateStaleFrame(frame)
            return null
        }
        return NativeJpegFrameSnapshot(frame.jpeg, frame.capturedAtMs)
    }

    /**
     * A stale frame is a loss of live visual supervision. Revoke gameplay input
     * once, atomically with the frame identity check, so a delayed reader cannot
     * disarm a newer frame that has already replaced it.
     */
    private fun invalidateStaleFrame(frame: CapturedFrame) {
        synchronized(this) {
            if (latestFrame === frame &&
                SystemClock.elapsedRealtime() - frame.capturedAtMs > MAX_FRAME_AGE_MS
            ) {
                latestFrame = null
                ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
            }
        }
    }

    /** Fresh native-frame timestamp without encoding a Base64 copy for WebView. */
    fun latestNativeFrameCapturedAtMs(): Long? =
        latestNativeJpegFrameSnapshot()?.capturedAtMs

    /** Read-only health check; unlike latestFrameSnapshot(), this never invalidates state or disarms input. */
    fun hasFreshFrameForDiagnostics(): Boolean {
        val frame = latestFrame ?: return false
        return SystemClock.elapsedRealtime() - frame.capturedAtMs <= MAX_FRAME_AGE_MS
    }

    /** Latest consented screen frame as base64 JPEG; null until a frame is captured. */
    fun latestFrameBase64(): String? = latestFrameSnapshot()?.first

    /** Monotonic capture time for the currently valid frame, or null when stale. */
    fun latestFrameCapturedAtMs(): Long? = latestFrameSnapshot()?.second

    fun stopCapture() {
        latestFrame = null
        lastFrameEncodeAtMs = 0L
        if (displayListenerRegistered) {
            displayManager.unregisterDisplayListener(displayListener)
            displayListenerRegistered = false
        }

        val display = virtualDisplay
        virtualDisplay = null
        display?.release()

        val reader = imageReader
        imageReader = null
        reader?.setOnImageAvailableListener(null, null)
        reader?.close()

        val activeProjection = projection
        projection = null
        activeProjection?.stop()

        captureWidth = 0
        captureHeight = 0
        captureDensity = 0
        val thread = workerThread
        workerThread = null
        workerHandler = null
        thread?.quitSafely()
    }

    override fun onDestroy() {
        // Service teardown must never leave gameplay input armed.
        ai.gamemind.input.GameMindInputAccessibilityService.disarmActiveService()
        stopCapture()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Game Mind screen capture",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private inline fun <reified T : android.os.Parcelable> Intent.getParcelableExtraCompat(
        key: String
    ): T? = if (Build.VERSION.SDK_INT >= 33) {
        getParcelableExtra(key, T::class.java)
    } else {
        @Suppress("DEPRECATION")
        getParcelableExtra(key)
    }

    companion object {
        const val EXTRA_RESULT_CODE = "gamemind.capture.RESULT_CODE"
        const val EXTRA_RESULT_DATA = "gamemind.capture.RESULT_DATA"
        private const val CHANNEL_ID = "gamemind_screen_capture"
        private const val NOTIFICATION_ID = 4102
        private const val ACTION_STOP_CAPTURE = "ai.gamemind.action.STOP_CAPTURE"
        private const val JPEG_QUALITY = 55
        private const val MIN_FRAME_INTERVAL_MS = 100L
        private const val MAX_FRAME_AGE_MS = 2_000L
    }
}
