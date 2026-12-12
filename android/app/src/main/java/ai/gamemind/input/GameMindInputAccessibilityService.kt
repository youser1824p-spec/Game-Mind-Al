package ai.gamemind.input

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * User-enabled gesture provider.
 *
 * Input is accepted only while the explicitly armed game package is the active
 * accessibility window. The service is never enabled programmatically.
 */
class GameMindInputAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        // A newly connected service never inherits a package armed by an older
        // service instance or accessibility session.
        synchronized(gestureLock) {
            targetGamePackage = null
            activeService = this
            if (!gestureInFlight.get()) lastGestureOutcome.set("idle")
        }
    }

    override fun onUnbind(intent: Intent?): Boolean {
        synchronized(gestureLock) {
            if (activeService === this) {
                targetGamePackage = null
                activeService = null
                if (!gestureInFlight.get()) lastGestureOutcome.set("service_unavailable")
            }
        }
        return super.onUnbind(intent)
    }

    override fun onRebind(intent: Intent?) {
        super.onRebind(intent)
        synchronized(gestureLock) {
            targetGamePackage = null
            activeService = this
            if (!gestureInFlight.get()) lastGestureOutcome.set("idle")
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

    override fun onInterrupt() {
        disarm()
    }

    override fun onDestroy() {
        synchronized(gestureLock) {
            if (activeService === this) {
                targetGamePackage = null
                activeService = null
                if (!gestureInFlight.get()) lastGestureOutcome.set("service_unavailable")
            }
        }
        super.onDestroy()
    }

    fun tap(x: Float, y: Float): Boolean {
        if (!isTargetGameActive() || !isInsideScreen(x, y)) return false
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, TAP_DURATION_MS))
            .build()
        return dispatchGestureGuarded(gesture)
    }

    fun swipe(
        startX: Float,
        startY: Float,
        endX: Float,
        endY: Float,
        durationMs: Long
    ): Boolean {
        if (!isTargetGameActive() ||
            !isInsideScreen(startX, startY) ||
            !isInsideScreen(endX, endY)
        ) return false

        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val safeDuration = durationMs.coerceIn(MIN_SWIPE_DURATION_MS, MAX_SWIPE_DURATION_MS)
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, safeDuration))
            .build()
        return dispatchGestureGuarded(gesture)
    }

    /**
     * Android cancels an in-progress gesture when another is dispatched.
     * Serialize gestures so a later action cannot silently interrupt an earlier one.
     */
    /** Dispatches movement and camera drags together as two pointers in one gesture. */
    fun multiSwipe(
        moveStartX: Float, moveStartY: Float, moveEndX: Float, moveEndY: Float,
        cameraStartX: Float, cameraStartY: Float, cameraEndX: Float, cameraEndY: Float,
        durationMs: Long
    ): Boolean {
        if (!isTargetGameActive()) return false
        if (!isInsideScreen(moveStartX, moveStartY) || !isInsideScreen(moveEndX, moveEndY) ||
            !isInsideScreen(cameraStartX, cameraStartY) || !isInsideScreen(cameraEndX, cameraEndY)
        ) return false

        val safeDuration = durationMs.coerceIn(MIN_SWIPE_DURATION_MS, MAX_MULTI_SWIPE_DURATION_MS)
        val movePath = Path().apply { moveTo(moveStartX, moveStartY); lineTo(moveEndX, moveEndY) }
        val cameraPath = Path().apply { moveTo(cameraStartX, cameraStartY); lineTo(cameraEndX, cameraEndY) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(movePath, 0, safeDuration))
            .addStroke(GestureDescription.StrokeDescription(cameraPath, 0, safeDuration))
            .build()
        return dispatchGestureGuarded(gesture)
    }

    private fun dispatchGestureGuarded(gesture: GestureDescription): Boolean =
        synchronized(gestureLock) {
            if (!isTargetGameActive() || !gestureInFlight.compareAndSet(false, true)) {
                return@synchronized false
            }
            lastGestureOutcome.set("pending")
            val accepted = try {
                dispatchGesture(gesture, object : GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        synchronized(gestureLock) {
                            lastGestureOutcome.set("completed")
                            gestureInFlight.set(false)
                        }
                    }

                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        synchronized(gestureLock) {
                            // A cancelled gesture invalidates the current input grant.
                            // Require an explicit re-arm before any later action can run.
                            targetGamePackage = null
                            lastGestureOutcome.set("cancelled")
                            gestureInFlight.set(false)
                        }
                    }
                }, null)
            } catch (_: RuntimeException) {
                gestureInFlight.set(false)
                false
            }
            if (!accepted) {
                // Android did not accept the gesture. Revoke the grant so a queued
                // follow-up action cannot run under the same stale authorization.
                targetGamePackage = null
                lastGestureOutcome.set("rejected")
                gestureInFlight.set(false)
            }
            accepted
        }

    private fun isTargetGameActive(): Boolean {
        val expected = targetGamePackage ?: return false
        val root = rootInActiveWindow ?: return false
        return try {
            root.packageName?.toString() == expected
        } finally {
            root.recycle()
        }
    }

    /**
     * Returns a bounded, read-only snapshot of visible semantic UI nodes.
     * The snapshot is scoped to the explicitly armed game package.
     */
    private fun snapshotVisibleElements(): String {
        if (!isTargetGameActive()) return JSONObject()
            .put("available", false).put("reason", "target_not_active").put("elements", JSONArray()).toString()
        val root = rootInActiveWindow ?: return JSONObject()
            .put("available", false).put("reason", "window_unavailable").put("elements", JSONArray()).toString()
        if (root.packageName?.toString() != targetGamePackage) {
            root.recycle()
            return JSONObject().put("available", false).put("reason", "target_window_changed")
                .put("elements", JSONArray()).toString()
        }
        val elements = JSONArray()
        var visited = 0
        fun visit(node: AccessibilityNodeInfo, path: String, depth: Int) {
            if (visited >= MAX_ACCESSIBILITY_NODES || depth > MAX_ACCESSIBILITY_DEPTH) return
            visited++
            if (node.isVisibleToUser) {
                val text = node.text?.toString()?.trim().orEmpty().take(MAX_NODE_TEXT_CHARS)
                val description = node.contentDescription?.toString()?.trim().orEmpty().take(MAX_NODE_TEXT_CHARS)
                if (text.isNotEmpty() || description.isNotEmpty() || node.isClickable) {
                    val bounds = Rect()
                    node.getBoundsInScreen(bounds)
                    elements.put(JSONObject()
                        .put("path", path)
                        .put("text", text)
                        .put("description", description)
                        .put("className", node.className?.toString().orEmpty().take(120))
                        .put("clickable", node.isClickable)
                        .put("enabled", node.isEnabled)
                        .put("bounds", JSONObject()
                            .put("left", bounds.left).put("top", bounds.top)
                            .put("right", bounds.right).put("bottom", bounds.bottom)))
                }
            }
            if (depth >= MAX_ACCESSIBILITY_DEPTH || visited >= MAX_ACCESSIBILITY_NODES) return
            for (index in 0 until node.childCount) {
                if (visited >= MAX_ACCESSIBILITY_NODES) break
                val child = node.getChild(index) ?: continue
                try { visit(child, if (path.isEmpty()) index.toString() else "$path.$index", depth + 1) }
                finally { child.recycle() }
            }
        }
        try {
            visit(root, "", 0)
        } finally {
            root.recycle()
        }
        return JSONObject().put("available", true).put("package", targetGamePackage)
            .put("truncated", visited >= MAX_ACCESSIBILITY_NODES)
            .put("elements", elements).toString()
    }

    /**
     * Clicks only one uniquely matching, visible, enabled, clickable node.
     * Ambiguous labels and stale/non-active windows are rejected.
     */
    private fun clickUniqueVisibleLabel(label: String): String {
        val expected = label.trim()
        if (expected.isEmpty() || expected.length > MAX_NODE_TEXT_CHARS) return JSONObject()
            .put("success", false).put("reason", "invalid_label").toString()
        if (!isTargetGameActive()) return JSONObject()
            .put("success", false).put("reason", "target_not_active").toString()
        val root = rootInActiveWindow ?: return JSONObject()
            .put("success", false).put("reason", "window_unavailable").toString()
        if (root.packageName?.toString() != targetGamePackage) {
            root.recycle()
            return JSONObject().put("success", false).put("reason", "target_window_changed").toString()
        }
        val matches = mutableListOf<AccessibilityNodeInfo>()
        var visited = 0
        var scanIncomplete = false
        fun visit(node: AccessibilityNodeInfo, depth: Int) {
            if (visited >= MAX_ACCESSIBILITY_NODES || depth > MAX_ACCESSIBILITY_DEPTH) {
                scanIncomplete = true
                return
            }
            visited++
            val text = node.text?.toString()?.trim()
            val description = node.contentDescription?.toString()?.trim()
            if (node.isVisibleToUser && node.isEnabled && node.isClickable &&
                (text == expected || description == expected)
            ) matches.add(AccessibilityNodeInfo.obtain(node))
            if (depth >= MAX_ACCESSIBILITY_DEPTH || visited >= MAX_ACCESSIBILITY_NODES) {
                if (node.childCount > 0) scanIncomplete = true
                return
            }
            for (index in 0 until node.childCount) {
                if (visited >= MAX_ACCESSIBILITY_NODES) {
                    scanIncomplete = true
                    break
                }
                val child = node.getChild(index) ?: continue
                try { visit(child, depth + 1) } finally { child.recycle() }
            }
        }
        try { visit(root, 0) } finally { root.recycle() }
        if (scanIncomplete) {
            matches.forEach { it.recycle() }
            return JSONObject().put("success", false).put("reason", "scan_incomplete")
                .put("visited", visited).toString()
        }
        if (matches.isEmpty()) return JSONObject()
            .put("success", false).put("reason", "no_unique_clickable_match").toString()
        if (matches.size != 1) {
            matches.forEach { it.recycle() }
            return JSONObject().put("success", false).put("reason", "ambiguous_match")
                .put("matches", matches.size).toString()
        }
        val target = matches.single()
        return try {
            val success = isTargetGameActive() &&
                target.isVisibleToUser && target.isEnabled && target.isClickable &&
                target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            JSONObject().put("success", success)
                .put("reason", if (success) "clicked" else "click_rejected").toString()
        } finally {
            target.recycle()
        }
    }

    private fun isInsideScreen(x: Float, y: Float): Boolean {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        (getSystemService(WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)
        return x.isFinite() && y.isFinite() &&
            x >= 0f && y >= 0f &&
            x < metrics.widthPixels && y < metrics.heightPixels
    }

    fun disarm() {
        synchronized(gestureLock) {
            targetGamePackage = null
        }
    }

    companion object {
        // Shared across AccessibilityService instances so reconnect cannot forget
        // an accepted gesture or dispatch a second gesture before its callback.
        private val gestureLock = Any()
        private val gestureInFlight = AtomicBoolean(false)
        private val lastGestureOutcome = AtomicReference("service_unavailable")
        private const val TAP_DURATION_MS = 55L
        private const val MIN_SWIPE_DURATION_MS = 100L
        private const val MAX_SWIPE_DURATION_MS = 1000L
        private const val MAX_MULTI_SWIPE_DURATION_MS = 1000L
        private const val MAX_ACCESSIBILITY_NODES = 80
        private const val MAX_ACCESSIBILITY_DEPTH = 10
        private const val MAX_NODE_TEXT_CHARS = 160

        @Volatile
        private var activeService: GameMindInputAccessibilityService? = null

        @Volatile
        private var targetGamePackage: String? = null

        /** Arms input for one package chosen by the user; call only after explicit selection. */
        fun armForPackage(packageName: String): Boolean {
            if (!PACKAGE_NAME.matches(packageName)) return false
            val service = activeService ?: return false
            return synchronized(gestureLock) {
                if (activeService !== service) return@synchronized false
                // Never transfer the input grant while an accepted gesture may
                // still be executing against the previously active game window.
                if (gestureInFlight.get()) {
                    targetGamePackage = null
                    return@synchronized false
                }
                targetGamePackage = packageName
                true
            }
        }

        /** Reports service availability without arming input. */
        fun isServiceConnected(): Boolean = activeService != null

        /** Read-only lifecycle outcome of the most recently submitted gesture. */
        fun getActiveGestureOutcome(): String = lastGestureOutcome.get()

        /** True only when the selected package is armed and is the active accessibility window. */
        fun isTargetGameActive(packageName: String): Boolean {
            if (targetGamePackage != packageName) return false
            return activeService?.isTargetGameActive() == true
        }

        fun disarmActiveService() {
            val service = activeService
            if (service != null) {
                service.disarm()
            } else {
                targetGamePackage = null
            }
        }

        /** Read-only semantic snapshot; returns JSON and never arms the service. */
        fun snapshotActiveGameElements(): String =
            activeService?.snapshotVisibleElements()
                ?: JSONObject().put("available", false).put("reason", "service_unavailable")
                    .put("elements", JSONArray()).toString()

        /** Exact-label click guarded by unique-match and active-package checks. */
        fun clickUniqueActiveGameElement(label: String): String =
            activeService?.clickUniqueVisibleLabel(label)
                ?: JSONObject().put("success", false).put("reason", "service_unavailable").toString()

        fun tapActiveGame(x: Float, y: Float): Boolean =
            activeService?.tap(x, y) ?: false

        fun swipeActiveGame(
            startX: Float,
            startY: Float,
            endX: Float,
            endY: Float,
            durationMs: Long
        ): Boolean = activeService?.swipe(
            startX, startY, endX, endY, durationMs
        ) ?: false

        fun multiSwipeActiveGame(
            moveStartX: Float, moveStartY: Float, moveEndX: Float, moveEndY: Float,
            cameraStartX: Float, cameraStartY: Float, cameraEndX: Float, cameraEndY: Float,
            durationMs: Long
        ): Boolean = activeService?.multiSwipe(
            moveStartX, moveStartY, moveEndX, moveEndY,
            cameraStartX, cameraStartY, cameraEndX, cameraEndY, durationMs
        ) ?: false

        private val PACKAGE_NAME = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+$")
    }
}
