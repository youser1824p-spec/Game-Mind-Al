package ai.gamemind.overlay

import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * User-invoked translation window. It displays only text explicitly passed by
 * the trusted in-app OCR panel; it does not capture the screen or read other apps.
 */
class GenshinTranslationOverlayService : Service() {
    private var windowManager: WindowManager? = null
    private var overlay: android.view.View? = null
    private var sourceView: TextView? = null
    private var translationView: TextView? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HIDE -> {
                removeOverlay()
                stopSelf(startId)
            }
            ACTION_SHOW -> {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || !Settings.canDrawOverlays(this)) {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                val source = intent.getStringExtra(EXTRA_SOURCE).orEmpty().take(MAX_TEXT_CHARS)
                val translation = intent.getStringExtra(EXTRA_TRANSLATION).orEmpty().take(MAX_TEXT_CHARS)
                if (source.isBlank() && translation.isBlank()) {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                showOrUpdate(source, translation)
            }
            else -> stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    private fun showOrUpdate(source: String, translation: String) {
        if (overlay != null) {
            sourceView?.text = source
            translationView?.text = translation
            return
        }
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        windowManager = wm
        val density = resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(12))
            background = GradientDrawable().apply {
                setColor(0xF21A2922.toInt())
                cornerRadius = dp(14).toFloat()
                setStroke(dp(1), 0xFFB99A57.toInt())
            }
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val title = TextView(this).apply {
            text = "ترجمة Genshin"
            setTextColor(0xFFFFD98A.toInt())
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
        }
        val close = Button(this).apply {
            text = "إغلاق"
            setOnClickListener { stopSelf() }
        }
        header.addView(title, LinearLayout.LayoutParams(0, dp(42), 1f))
        header.addView(close, LinearLayout.LayoutParams(dp(76), dp(42)))
        sourceView = TextView(this).apply {
            text = source
            setTextColor(0xFFE4EAE6.toInt())
            textSize = 13f
            textDirection = TextView.TEXT_DIRECTION_RTL
            maxLines = 8
        }
        translationView = TextView(this).apply {
            text = translation
            setTextColor(0xFFFFFFFF.toInt())
            textSize = 16f
            textDirection = TextView.TEXT_DIRECTION_RTL
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 10
        }
        container.addView(header)
        container.addView(sourceView)
        container.addView(translationView)
        val params = LayoutParams(
            (resources.displayMetrics.widthPixels - dp(24)).coerceAtLeast(dp(240)),
            LayoutParams.WRAP_CONTENT,
            LayoutParams.TYPE_APPLICATION_OVERLAY,
            LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(42)
        }
        try {
            wm.addView(container, params)
            overlay = container
        } catch (_: Exception) {
            overlay = null
            sourceView = null
            translationView = null
            stopSelf()
        }
    }

    private fun removeOverlay() {
        val current = overlay ?: return
        runCatching { windowManager?.removeView(current) }
        overlay = null
        sourceView = null
        translationView = null
        windowManager = null
    }

    override fun onDestroy() {
        removeOverlay()
        super.onDestroy()
    }

    companion object {
        const val ACTION_SHOW = "ai.gamemind.overlay.SHOW_TRANSLATION"
        const val ACTION_HIDE = "ai.gamemind.overlay.HIDE_TRANSLATION"
        const val EXTRA_SOURCE = "source_text"
        const val EXTRA_TRANSLATION = "arabic_translation"
        private const val MAX_TEXT_CHARS = 6000
    }
}
