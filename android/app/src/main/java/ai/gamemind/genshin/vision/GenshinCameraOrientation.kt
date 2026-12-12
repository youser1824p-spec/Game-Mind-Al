// SPDX-License-Identifier: GPL-3.0-only
package ai.gamemind.genshin.vision

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.abs
import kotlin.math.max

/**
 * Experimental minimap camera-rotation estimator adapted from the radial-edge
 * approach used by BetterGI. It estimates camera rotation only; it does not
 * identify the player marker, world heading, or authorize movement.
 *
 * Input is a caller-owned BGR or grayscale minimap Mat. The input is never
 * modified. The caller remains responsible for releasing the Mat.
 */
object GenshinCameraOrientation {
    data class Estimate(
        val available: Boolean,
        val angleDegrees: Float? = null,
        val peakScore: Int = 0,
        val reason: String? = null,
    )

    /**
     * Estimates the minimap view-sector rotation in image coordinates.
     * The expected crop is a square minimap; 212x212 is the reference size.
     */
    fun estimate(miniMap: Mat): Estimate {
        if (miniMap.empty() || miniMap.rows() < 80 || miniMap.cols() < 80 ||
            miniMap.channels() !in setOf(1, 3)
        ) {
            return Estimate(false, reason = "invalid_minimap")
        }

        val gray = Mat()
        val polar = Mat()
        val rotated = Mat()
        val gradient = Mat()
        try {
            if (miniMap.channels() == 3) {
                Imgproc.cvtColor(miniMap, gray, Imgproc.COLOR_BGR2GRAY)
            } else {
                miniMap.copyTo(gray)
            }
            Imgproc.GaussianBlur(gray, gray, Size(3.0, 3.0), 0.0)

            val center = Point(gray.cols() / 2.0, gray.rows() / 2.0)
            // Match BetterGI's polar radius and central radial sampling band.
            val maxRadius = 360.0

            Imgproc.warpPolar(
                gray,
                polar,
                Size(360.0, 360.0),
                center,
                maxRadius,
                Imgproc.INTER_LINEAR or Imgproc.WARP_POLAR_LINEAR,
            )

            // Ignore the center icon and outer rim; retain the middle radial band.
            val radialStart = 10.coerceAtMost(polar.cols() - 2)
            val radialWidth = minOf(70, polar.cols() - radialStart)
            if (radialWidth < 8 || polar.rows() < 360) {
                return Estimate(false, reason = "polar_transform_unavailable")
            }
            val bandView = polar.submat(Rect(radialStart, 0, radialWidth, 360))
            try {
                Core.rotate(bandView, rotated, Core.ROTATE_90_COUNTERCLOCKWISE)
            } finally {
                bandView.release()
            }

            Imgproc.Scharr(rotated, gradient, CvType.CV_32F, 1, 0)
            val values = FloatArray((gradient.total() * gradient.channels()).toInt())
            gradient.get(0, 0, values)
            if (values.size < 3 * 360) {
                return Estimate(false, reason = "insufficient_gradient_data")
            }

            val rising = IntArray(360)
            val falling = IntArray(360)
            findPeaks(values).forEach { rising[it % 360]++ }
            val inverted = FloatArray(values.size) { -values[it] }
            findPeaks(inverted).forEach { falling[it % 360]++ }

            val leftEdge = IntArray(360) { max(rising[it] - falling[it], 0) }
            val rightEdge = IntArray(360) { max(falling[it] - rising[it], 0) }

            val paired = IntArray(360)
            for (offset in -2..2) {
                val shiftedRight = shift(rightEdge, -90 + offset)
                val weight = 3 - abs(offset)
                for (angle in 0 until 360) {
                    paired[angle] += leftEdge[angle] * shiftedRight[angle] * weight / 3
                }
            }

            val smoothed = IntArray(360)
            for (offset in -2..2) {
                val shifted = shift(paired, offset)
                val weight = 3 - abs(offset)
                for (angle in 0 until 360) {
                    smoothed[angle] += shifted[angle] * weight / 3
                }
            }

            var bestIndex = 0
            for (index in 1 until smoothed.size) {
                if (smoothed[index] > smoothed[bestIndex]) bestIndex = index
            }
            val bestScore = smoothed[bestIndex]
            if (bestScore <= 0) {
                return Estimate(false, reason = "no_stable_view_sector")
            }

            val normalized = (bestIndex + 45) % 360
            return Estimate(
                available = true,
                angleDegrees = normalized.toFloat(),
                peakScore = bestScore,
            )
        } catch (_: Exception) {
            return Estimate(false, reason = "orientation_analysis_failed")
        } finally {
            gray.release()
            polar.release()
            rotated.release()
            gradient.release()
        }
    }

    private fun findPeaks(values: FloatArray): List<Int> {
        if (values.size < 3) return emptyList()
        val peaks = ArrayList<Int>()
        for (index in 1 until values.lastIndex) {
            if (values[index] > values[index - 1] && values[index] > values[index + 1]) {
                peaks.add(index)
            }
        }
        return peaks
    }

    private fun shift(values: IntArray, amount: Int): IntArray {
        val size = values.size
        return IntArray(size) { index -> values[Math.floorMod(index - amount, size)] }
    }
}
