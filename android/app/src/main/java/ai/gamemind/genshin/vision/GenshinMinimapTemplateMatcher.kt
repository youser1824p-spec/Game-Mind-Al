// SPDX-License-Identifier: GPL-3.0-only
//
// Adapted from BetterGI's OpenCV template-matching implementation:
// https://github.com/babalae/better-genshin-impact
// Source revision: 5d99958ea5c985605798c173b10802345aa5ee12
// Original project license: GNU General Public License v3.0.
//
// This file provides candidate map matching only. It does not identify the
// player marker, verify world heading, or authorize gameplay input.
package ai.gamemind.genshin.vision

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Bounded-memory port of BetterGI's coarse-color + fine-grayscale minimap matcher.
 *
 * The caller supplies already north-aligned minimap pixels and a single-channel
 * mask that excludes the player icon/UI regions. Map Mats are caller-owned and
 * are never retained or released by this class.
 *
 * This class deliberately returns an unverified coordinate candidate. A match
 * is not proof that the matched feature is the player marker.
 */
class GenshinMinimapTemplateMatcher(
    private val coarseSize: Int = 52,
    private val fineSize: Int = 260,
    private val roughZoom: Float = 5f,
    private val roughSearchRadius: Int = 50,
    private val exactSearchRadius: Int = 20,
) {
    data class MapLayer(
        val layerId: String,
        val mapId: String,
        val region: String,
        val floor: String,
        val scale: Float,
        val top: Float,
        val left: Float,
        val colorMap: Mat,
        val grayMap: Mat,
        val orientationReference: OrientationReference? = null,
    )

    /** Optional map-local direction provenance; never proof of north or movement permission. */
    data class OrientationReference(
        val coordinateSpaceId: String,
        val vectorX: Float,
        val vectorY: Float,
        val referenceSource: String,
        val calibrationId: String,
        val verificationMethod: String,
        val recordedAtUtc: String?,
        val verified: Boolean = false,
    )

    data class PreviousPosition(
        val layerId: String,
        val x: Float,
        val y: Float,
    )

    data class Match(
        val available: Boolean,
        val verified: Boolean = false,
        val canGuideMovement: Boolean = false,
        val layerId: String,
        val mapId: String,
        val region: String,
        val floor: String,
        val x: Float,
        val y: Float,
        val coarseConfidence: Double,
        val fineConfidence: Double,
        val reason: String = "unverified_minimap_map_match",
    )

    private data class CoarseResult(
        val layer: MapLayer,
        val mapX: Int,
        val mapY: Int,
        val confidence: Double,
    )

    init {
        require(coarseSize >= 16 && fineSize >= coarseSize)
        require(roughZoom > 0f && roughSearchRadius > 0 && exactSearchRadius > 0)
    }

    /**
     * rank 0/1/2 uses BetterGI's 0.99/0.97/0.95 coarse confidence gates.
     * [minFineConfidence] is caller-configurable because it must be calibrated
     * against the exact map assets and capture pipeline before being trusted.
     */
    @Synchronized
    fun match(
        minimapBgr: Mat,
        minimapMask: Mat,
        layers: List<MapLayer>,
        expectedMapId: String,
        expectedRegion: String,
        expectedFloor: String,
        rank: Int = 2,
        previous: PreviousPosition? = null,
        minFineConfidence: Double = 0.95,
    ): Match? {
        if (minimapBgr.empty() || minimapBgr.channels() != 3 ||
            minimapBgr.rows() < 80 || minimapBgr.cols() < 80 ||
            minimapBgr.rows() != minimapBgr.cols() ||
            minimapMask.empty() || minimapMask.type() != CvType.CV_8UC1 ||
            minimapMask.rows() != minimapBgr.rows() ||
            minimapMask.cols() != minimapBgr.cols() ||
            layers.isEmpty() || expectedMapId.isBlank() || expectedMapId.length > 80 ||
            expectedRegion.isBlank() || expectedRegion.length > 80 ||
            expectedFloor.isBlank() || expectedFloor.length > 40 ||
            rank !in 0..2 || !minFineConfidence.isFinite() || minFineConfidence !in 0.0..1.0
        ) return null

        // Only search the exact map, region, and floor confirmed by the active calibration.
        // A nearby-looking layer from another floor must never become the returned candidate.
        val validLayers = layers.filter {
            it.layerId.isNotBlank() && it.mapId == expectedMapId &&
                it.region == expectedRegion && it.floor == expectedFloor &&
                it.scale.isFinite() && it.scale > 0f &&
                !it.colorMap.empty() && it.colorMap.type() == CvType.CV_8UC3 &&
                !it.grayMap.empty() && it.grayMap.type() == CvType.CV_8UC1
        }
        if (validLayers.isEmpty()) return null

        val coarseColor = Mat()
        val coarseMask = Mat()
        val gray = Mat()
        val fineGray = Mat()
        val fineMask = Mat()
        try {
            Imgproc.resize(
                minimapBgr, coarseColor, Size(coarseSize.toDouble(), coarseSize.toDouble()),
                0.0, 0.0, Imgproc.INTER_AREA
            )
            Imgproc.resize(
                minimapMask, coarseMask, Size(coarseSize.toDouble(), coarseSize.toDouble()),
                0.0, 0.0, Imgproc.INTER_NEAREST
            )
            Imgproc.cvtColor(minimapBgr, gray, Imgproc.COLOR_BGR2GRAY)
            Imgproc.resize(
                gray, fineGray, Size(fineSize.toDouble(), fineSize.toDouble()),
                0.0, 0.0, Imgproc.INTER_CUBIC
            )
            Imgproc.resize(
                minimapMask, fineMask, Size(fineSize.toDouble(), fineSize.toDouble()),
                0.0, 0.0, Imgproc.INTER_NEAREST
            )

            val coarse = findCoarseMatch(coarseColor, coarseMask, validLayers, previous)
                ?: return null
            val thresholds = doubleArrayOf(0.99, 0.97, 0.95)
            if (coarse.confidence < thresholds[rank]) return null

            val world = mapToWorld(
                coarse.layer, coarse.mapX.toFloat(), coarse.mapY.toFloat(),
                roughZoom, coarseSize
            )
            val fineCenter = worldToMap(coarse.layer, world.first, world.second, 1f)
            val fineRect = centeredRect(
                fineCenter.first, fineCenter.second, exactSearchRadius, fineSize,
                coarse.layer.grayMap.cols(), coarse.layer.grayMap.rows()
            ) ?: return null

            val fineRoi = coarse.layer.grayMap.submat(fineRect)
            val fineResult = Mat()
            try {
                Imgproc.matchTemplate(
                    fineRoi, fineGray, fineResult, Imgproc.TM_SQDIFF, fineMask
                )
                val extrema = Core.minMaxLoc(fineResult)
                val fineConfidence = normalizedSqDiffConfidence(
                    fineGray, fineMask, extrema.minVal
                )
                if (!fineConfidence.isFinite() || fineConfidence < minFineConfidence) return null

                val mapX = fineRect.x + extrema.minLoc.x.toInt()
                val mapY = fineRect.y + extrema.minLoc.y.toInt()
                val position = mapToWorld(
                    coarse.layer, mapX.toFloat(), mapY.toFloat(), 1f, fineSize
                )
                return Match(
                    available = true,
                    layerId = coarse.layer.layerId,
                    mapId = coarse.layer.mapId,
                    region = coarse.layer.region,
                    floor = coarse.layer.floor,
                    x = position.first,
                    y = position.second,
                    coarseConfidence = coarse.confidence,
                    fineConfidence = fineConfidence,
                )
            } finally {
                fineRoi.release()
                fineResult.release()
            }
        } finally {
            coarseColor.release()
            coarseMask.release()
            gray.release()
            fineGray.release()
            fineMask.release()
        }
    }

    private fun findCoarseMatch(
        query: Mat,
        mask: Mat,
        layers: List<MapLayer>,
        previous: PreviousPosition?,
    ): CoarseResult? {
        val preferred = previous?.let { p -> layers.firstOrNull { it.layerId == p.layerId } }
        if (preferred != null) {
            val center = worldToMap(preferred, previous.x, previous.y, roughZoom)
            val rect = centeredRect(
                center.first, center.second, (roughSearchRadius * preferred.scale).roundToInt(),
                coarseSize, preferred.colorMap.cols(), preferred.colorMap.rows()
            )
            if (rect != null) {
                val local = matchCoarseLayer(preferred, query, mask, rect)
                if (local != null && local.confidence >= 0.99) return local
            }
        }

        var best: CoarseResult? = null
        for (layer in layers) {
            val full = Rect(0, 0, layer.colorMap.cols(), layer.colorMap.rows())
            val result = matchCoarseLayer(layer, query, mask, full) ?: continue
            if (best == null || result.confidence > best.confidence) best = result
        }
        return best
    }

    private fun matchCoarseLayer(
        layer: MapLayer,
        query: Mat,
        mask: Mat,
        searchRect: Rect,
    ): CoarseResult? {
        if (searchRect.width < coarseSize || searchRect.height < coarseSize) return null
        val sourceRoi = layer.colorMap.submat(searchRect)
        val queryMasked = Mat()
        val maskFloat = Mat()
        val crossCorrelation = Mat()
        val temporary = Mat()
        val sourceChannels = ArrayList<Mat>(3)
        val sourceSquaredChannels = ArrayList<Mat>(3)
        val queryChannels = ArrayList<Mat>(3)
        val sourceFloat = Mat()
        val sourceSquared = Mat()
        try {
            Core.bitwise_and(query, query, queryMasked, mask)
            mask.convertTo(maskFloat, CvType.CV_32F, 1.0 / 255.0)
            Core.split(sourceRoi, sourceChannels)
            Core.split(queryMasked, queryChannels)
            sourceRoi.convertTo(sourceFloat, CvType.CV_32F)
            Core.multiply(sourceFloat, sourceFloat, sourceSquared)
            Core.split(sourceSquared, sourceSquaredChannels)

            var templateEnergy = 0.0
            var worstEnergy = 0.0
            for (channel in 0 until 3) {
                val q = queryChannels[channel]
                val inverted = Mat()
                val maximum = Mat()
                try {
                    templateEnergy += Core.norm(q, Core.NORM_L2SQR)
                    Core.bitwise_not(q, inverted)
                    Core.max(q, inverted, maximum)
                    worstEnergy += Core.norm(maximum, Core.NORM_L2SQR, mask)

                    Imgproc.matchTemplate(
                        sourceChannels[channel], q, temporary, Imgproc.TM_CCORR
                    )
                    if (channel == 0) temporary.copyTo(crossCorrelation)
                    else Core.add(crossCorrelation, temporary, crossCorrelation)
                } finally {
                    inverted.release()
                    maximum.release()
                }
            }
            if (worstEnergy <= 0.0) return null

            Core.multiply(crossCorrelation, Scalar.all(-2.0), crossCorrelation)
            for (channel in 0 until 3) {
                Imgproc.matchTemplate(
                    sourceSquaredChannels[channel], maskFloat, temporary, Imgproc.TM_CCORR
                )
                Core.add(crossCorrelation, temporary, crossCorrelation)
            }
            val extrema = Core.minMaxLoc(crossCorrelation)
            val rawSquaredDifference = extrema.minVal + templateEnergy
            val confidence = (1.0 - rawSquaredDifference / worstEnergy).coerceIn(0.0, 1.0)
            if (!confidence.isFinite()) return null
            return CoarseResult(
                layer,
                searchRect.x + extrema.minLoc.x.toInt(),
                searchRect.y + extrema.minLoc.y.toInt(),
                confidence,
            )
        } finally {
            sourceRoi.release()
            queryMasked.release()
            maskFloat.release()
            crossCorrelation.release()
            temporary.release()
            sourceFloat.release()
            sourceSquared.release()
            sourceChannels.forEach { it.release() }
            sourceSquaredChannels.forEach { it.release() }
            queryChannels.forEach { it.release() }
        }
    }

    private fun normalizedSqDiffConfidence(template: Mat, mask: Mat, value: Double): Double {
        val inverted = Mat()
        val maximum = Mat()
        try {
            Core.bitwise_not(template, inverted)
            Core.max(template, inverted, maximum)
            val worst = Core.norm(maximum, Core.NORM_L2SQR, mask)
            if (!worst.isFinite() || worst <= 0.0 || !value.isFinite()) return 0.0
            return (1.0 - value / worst).coerceIn(0.0, 1.0)
        } finally {
            inverted.release()
            maximum.release()
        }
    }

    private fun worldToMap(layer: MapLayer, x: Float, y: Float, zoom: Float): Pair<Int, Int> {
        return (
            (layer.left - x) * layer.scale / zoom
        ).roundToInt() to (
            (layer.top - y) * layer.scale / zoom
        ).roundToInt()
    }

    private fun mapToWorld(
        layer: MapLayer,
        x: Float,
        y: Float,
        zoom: Float,
        templateSize: Int,
    ): Pair<Float, Float> {
        return (
            layer.left - (x + templateSize / 2f) * zoom / layer.scale
        ) to (
            layer.top - (y + templateSize / 2f) * zoom / layer.scale
        )
    }

    private fun centeredRect(
        centerX: Int,
        centerY: Int,
        radius: Int,
        templateSize: Int,
        boundsWidth: Int,
        boundsHeight: Int,
    ): Rect? {
        val left = max(0, centerX - radius - templateSize / 2)
        val top = max(0, centerY - radius - templateSize / 2)
        val right = min(boundsWidth, centerX + radius + templateSize / 2)
        val bottom = min(boundsHeight, centerY + radius + templateSize / 2)
        if (right - left < templateSize || bottom - top < templateSize) return null
        return Rect(left, top, right - left, bottom - top)
    }
}
