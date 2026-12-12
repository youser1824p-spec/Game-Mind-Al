// SPDX-License-Identifier: GPL-3.0-only
package ai.gamemind.genshin.vision

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.min

/**
 * Converts a calibrated screen rectangle into a square minimap candidate input.
 *
 * The supplied rotation must come from an independently validated north-alignment
 * source. GenshinCameraOrientation is diagnostic only and must not be treated as
 * proof of north. This class does not identify the player or authorize movement.
 */
object GenshinMinimapFramePreprocessor {
    class PreparedFrame internal constructor(
        val minimapBgr: Mat,
        val minimapMask: Mat,
    ) : Closeable {
        override fun close() {
            minimapBgr.release()
            minimapMask.release()
        }
    }

    /**
     * [normalizedRect] uses full-frame coordinates in the inclusive range 0..1.
     * [rotationDegrees] is an explicit caller-supplied alignment correction.
     * [centerExclusionRadiusFraction] must be calibrated for the active HUD scale.
     */
    fun prepare(
        fullFrameBgr: Mat,
        normalizedRect: RectF,
        rotationDegrees: Double,
        centerExclusionRadiusFraction: Double,
        outerRadiusFraction: Double = 0.46,
    ): PreparedFrame {
        require(!fullFrameBgr.empty() && fullFrameBgr.type() == CvType.CV_8UC3) {
            "Expected a non-empty 8-bit BGR screen frame"
        }
        require(
            normalizedRect.left.isFinite() && normalizedRect.top.isFinite() &&
                normalizedRect.right.isFinite() && normalizedRect.bottom.isFinite() &&
                normalizedRect.left >= 0.0 && normalizedRect.top >= 0.0 &&
                normalizedRect.right <= 1.0 && normalizedRect.bottom <= 1.0 &&
                normalizedRect.right > normalizedRect.left &&
                normalizedRect.bottom > normalizedRect.top
        ) { "Invalid normalized minimap rectangle" }
        require(rotationDegrees.isFinite() && rotationDegrees in -180.0..180.0) {
            "Invalid explicit rotation correction"
        }
        require(centerExclusionRadiusFraction.isFinite() &&
            centerExclusionRadiusFraction in 0.05..0.24) {
            "Center exclusion radius must be calibrated and within supported bounds"
        }
        require(outerRadiusFraction.isFinite() && outerRadiusFraction in 0.35..0.49 &&
            centerExclusionRadiusFraction < outerRadiusFraction) {
            "Invalid circular minimap mask bounds"
        }

        val frameWidth = fullFrameBgr.cols()
        val frameHeight = fullFrameBgr.rows()
        val left = floor(normalizedRect.left * frameWidth).toInt().coerceIn(0, frameWidth - 1)
        val top = floor(normalizedRect.top * frameHeight).toInt().coerceIn(0, frameHeight - 1)
        val right = ceil(normalizedRect.right * frameWidth).toInt().coerceIn(left + 1, frameWidth)
        val bottom = ceil(normalizedRect.bottom * frameHeight).toInt().coerceIn(top + 1, frameHeight)
        val regionWidth = right - left
        val regionHeight = bottom - top
        val squareSize = min(regionWidth, regionHeight)
        require(squareSize >= 80) { "Calibrated minimap region is too small" }
        val aspectRatio = regionWidth.toDouble() / regionHeight.toDouble()
        require(aspectRatio in 0.80..1.25) {
            "Calibrated minimap rectangle is too far from square; recalibrate its corners"
        }

        val cropLeft = left + (regionWidth - squareSize) / 2
        val cropTop = top + (regionHeight - squareSize) / 2
        val source = fullFrameBgr.submat(Rect(cropLeft, cropTop, squareSize, squareSize))
        val rotation = Imgproc.getRotationMatrix2D(
            Point(squareSize / 2.0, squareSize / 2.0),
            rotationDegrees,
            1.0,
        )
        val rotated = Mat()
        val mask = Mat.zeros(squareSize, squareSize, CvType.CV_8UC1)
        try {
            Imgproc.warpAffine(
                source,
                rotated,
                rotation,
                Size(squareSize.toDouble(), squareSize.toDouble()),
                Imgproc.INTER_LINEAR,
                Core.BORDER_CONSTANT,
                Scalar(0.0, 0.0, 0.0),
            )
            val center = Point(squareSize / 2.0, squareSize / 2.0)
            Imgproc.circle(
                mask,
                center,
                (squareSize * outerRadiusFraction).toInt(),
                Scalar(255.0),
                -1,
            )
            Imgproc.circle(
                mask,
                center,
                (squareSize * centerExclusionRadiusFraction).toInt(),
                Scalar(0.0),
                -1,
            )
            return PreparedFrame(rotated, mask)
        } catch (error: Exception) {
            rotated.release()
            mask.release()
            throw error
        } finally {
            source.release()
            rotation.release()
        }
    }

    data class RectF(
        val left: Double,
        val top: Double,
        val right: Double,
        val bottom: Double,
    )
}
