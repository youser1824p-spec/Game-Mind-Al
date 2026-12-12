// SPDX-License-Identifier: MIT
//
// Adapted from the SIFT + Lowe-ratio + RANSAC localization approach in
// Genshin Navigator (MIT), src/genshin_navigator/matcher.py.
// https://github.com/MaxWay12/Genshin-Navigator
// See third_party/Genshin-Navigator-MIT/NOTICE.md.
//
// This returns a map-position candidate only. It does not verify player identity,
// world-facing direction, or authorize gameplay input.
package ai.gamemind.genshin.vision

import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.Mat
import org.opencv.core.MatOfDMatch
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.features2d.BFMatcher
import org.opencv.features2d.DescriptorMatcher
import org.opencv.features2d.SIFT
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.atan2
import kotlin.math.hypot

/**
 * Rotation-tolerant minimap localization using SIFT feature correspondences.
 *
 * Unlike the template matcher, this method estimates the 2D rotation and scale
 * between a minimap crop and the supplied reference layer from matched features.
 * The result is relative to that layer; it does not independently establish geographic north.
 *
 * The minimap crop and mask must come from the current calibrated screen frame.
 * The mask should exclude the fixed player icon and HUD overlays. Reference map
 * Mats remain caller-owned. This class caches feature descriptors for one layer
 * at a time and releases that cache when the layer changes or this object closes.
 */
class GenshinMinimapFeatureMatcher(
    private val maxFeatures: Int = 3000,
    private val minMatches: Int = 12,
    private val minInliers: Int = 8,
    private val ratioThreshold: Double = 0.72,
    private val minScale: Double = 0.20,
    private val maxScale: Double = 5.0,
    private val minConfidence: Double = 0.35,
) : Closeable {
    /** Minimal caller-owned map-layer view; independent of the GPL template matcher type. */
    data class ReferenceLayer(
        val layerId: String,
        val mapId: String,
        val region: String,
        val floor: String,
        val scale: Float,
        val top: Float,
        val left: Float,
        val grayMap: Mat,
        val orientationReference: ReferenceLayerOrientation? = null,
    )

    /** Provenance passed through from the map pack; it is never self-verified. */
    data class ReferenceLayerOrientation(
        val coordinateSpaceId: String,
        val vectorX: Float,
        val vectorY: Float,
        val referenceSource: String,
        val calibrationId: String,
        val verificationMethod: String,
        val recordedAtUtc: String?,
        val verified: Boolean = false,
    )

    data class Candidate(
        val available: Boolean,
        val verified: Boolean = false,
        val canGuideMovement: Boolean = false,
        val mapId: String,
        val region: String,
        val floor: String,
        val layerId: String? = null,
        val x: Float? = null,
        val y: Float? = null,
        val rotationDegrees: Float? = null,
        val scale: Float? = null,
        val confidence: Double = 0.0,
        val matches: Int = 0,
        val inliers: Int = 0,
        val reason: String,
    )

    private data class IndexedLayer(
        val source: ReferenceLayer,
        val keypoints: MatOfKeyPoint,
        val descriptors: Mat,
    ) : Closeable {
        override fun close() {
            keypoints.release()
            descriptors.release()
        }
    }

    private val detector = SIFT.create(maxFeatures, 3, 0.01, 15.0, 1.6)
    private val descriptorMatcher = BFMatcher.create(Core.NORM_L2, false)
    private var indexedLayer: IndexedLayer? = null
    private var closed = false

    init {
        require(maxFeatures in 256..6000)
        require(minMatches >= 4 && minInliers >= 3 && minInliers <= minMatches)
        require(ratioThreshold in 0.5..0.95)
        require(minScale > 0.0 && maxScale > minScale)
        require(minConfidence in 0.0..1.0)
    }

    @Synchronized
    fun match(
        minimapBgr: Mat,
        minimapMask: Mat,
        layers: List<ReferenceLayer>,
        expectedMapId: String,
        expectedRegion: String,
        expectedFloor: String,
    ): Candidate {
        fun unavailable(reason: String) = Candidate(
            available = false,
            mapId = expectedMapId,
            region = expectedRegion,
            floor = expectedFloor,
            reason = reason,
        )

        if (closed) return unavailable("matcher_closed")
        if (expectedMapId.isBlank() || expectedMapId.length > 80 ||
            expectedRegion.isBlank() || expectedRegion.length > 80 ||
            expectedFloor.isBlank() || expectedFloor.length > 40
        ) return unavailable("invalid_expected_map_identity")
        if (minimapBgr.empty() || minimapBgr.type() != org.opencv.core.CvType.CV_8UC3 ||
            minimapBgr.rows() < 80 || minimapBgr.cols() < 80 ||
            minimapMask.empty() || minimapMask.type() != org.opencv.core.CvType.CV_8UC1 ||
            minimapMask.rows() != minimapBgr.rows() ||
            minimapMask.cols() != minimapBgr.cols()
        ) return unavailable("invalid_minimap_or_mask")

        val eligibleLayers = layers.filter {
            it.mapId == expectedMapId && it.region == expectedRegion &&
                it.floor == expectedFloor && it.scale.isFinite() && it.scale > 0f &&
                !it.grayMap.empty() && it.grayMap.type() == org.opencv.core.CvType.CV_8UC1
        }
        if (eligibleLayers.isEmpty()) return unavailable("no_exact_map_layer")

        val queryGray = Mat()
        val queryKeypoints = MatOfKeyPoint()
        val queryDescriptors = Mat()
        val matcherPairs = ArrayList<MatOfDMatch>()
        val queryPoints = MatOfPoint2f()
        val referencePoints = MatOfPoint2f()
        val inlierMask = Mat()
        var transform = Mat()
        try {
            Imgproc.cvtColor(minimapBgr, queryGray, Imgproc.COLOR_BGR2GRAY)
            detector.detectAndCompute(queryGray, minimapMask, queryKeypoints, queryDescriptors)
            val queryKeypointArray = queryKeypoints.toArray()
            if (queryDescriptors.empty() || queryKeypointArray.size < minMatches) {
                return unavailable("not_enough_minimap_features")
            }

            var best: Candidate? = null
            for (layer in eligibleLayers) {
                val reference = indexLayer(layer) ?: continue
                matcherPairs.clear()
                descriptorMatcher.knnMatch(
                    queryDescriptors,
                    reference.descriptors,
                    matcherPairs,
                    2,
                )

                val good = ArrayList<org.opencv.core.DMatch>()
                val usedReferenceIndices = HashSet<Int>()
                for (pair in matcherPairs) {
                    val matches = pair.toArray()
                    if (matches.size >= 2 &&
                        matches[0].distance < ratioThreshold * matches[1].distance &&
                        usedReferenceIndices.add(matches[0].trainIdx)
                    ) {
                        good += matches[0]
                    }
                }
                matcherPairs.forEach { it.release() }
                matcherPairs.clear()
                if (good.size < minMatches) continue

                val referenceKeypoints = reference.keypoints.toArray()
                val from = Array(good.size) { index ->
                    val point = queryKeypointArray[good[index].queryIdx].pt
                    org.opencv.core.Point(point.x, point.y)
                }
                val to = Array(good.size) { index ->
                    val point = referenceKeypoints[good[index].trainIdx].pt
                    org.opencv.core.Point(point.x, point.y)
                }
                queryPoints.fromArray(*from)
                referencePoints.fromArray(*to)

                transform.release()
                inlierMask.release()
                transform = Calib3d.estimateAffinePartial2D(
                    queryPoints,
                    referencePoints,
                    inlierMask,
                    Calib3d.RANSAC,
                    4.0,
                    3000L,
                    0.995,
                    20L,
                )
                if (transform.empty() || inlierMask.empty()) continue

                val inlierBytes = ByteArray(inlierMask.rows() * inlierMask.cols())
                inlierMask.get(0, 0, inlierBytes)
                val inliers = inlierBytes.count { it.toInt() != 0 }
                if (inliers < minInliers) continue

                val matrix = DoubleArray(6)
                transform.get(0, 0, matrix)
                val a = matrix[0]
                val b = matrix[3]
                val scale = hypot(a, b)
                if (!scale.isFinite() || scale !in minScale..maxScale) continue

                val centerX = minimapBgr.cols() / 2.0
                val centerY = minimapBgr.rows() / 2.0
                val mapX = matrix[0] * centerX + matrix[1] * centerY + matrix[2]
                val mapY = matrix[3] * centerX + matrix[4] * centerY + matrix[5]
                if (!mapX.isFinite() || !mapY.isFinite() ||
                    mapX < 0.0 || mapX >= layer.grayMap.cols().toDouble() ||
                    mapY < 0.0 || mapY >= layer.grayMap.rows().toDouble()
                ) continue

                val inlierRatio = inliers.toDouble() / good.size
                val strength = minOf(1.0, inliers.toDouble() / maxOf(20, minInliers))
                val confidence = inlierRatio * strength
                if (!confidence.isFinite() || confidence < minConfidence) continue

                val candidate = Candidate(
                    available = true,
                    mapId = layer.mapId,
                    region = layer.region,
                    floor = layer.floor,
                    layerId = layer.layerId,
                    x = (layer.left - mapX / layer.scale).toFloat(),
                    y = (layer.top - mapY / layer.scale).toFloat(),
                    rotationDegrees = Math.toDegrees(atan2(b, a)).toFloat(),
                    scale = scale.toFloat(),
                    confidence = confidence,
                    matches = good.size,
                    inliers = inliers,
                    reason = "unverified_sift_map_candidate",
                )
                if (best == null || candidate.confidence > best.confidence) best = candidate
            }
            return best ?: unavailable("no_confident_feature_match")
        } catch (_: Exception) {
            return unavailable("feature_matching_failed")
        } finally {
            matcherPairs.forEach { it.release() }
            queryGray.release()
            queryKeypoints.release()
            queryDescriptors.release()
            queryPoints.release()
            referencePoints.release()
            inlierMask.release()
            transform.release()
        }
    }

    private fun indexLayer(
        layer: ReferenceLayer,
    ): IndexedLayer? {
        val cached = indexedLayer
        if (cached != null &&
            cached.source.layerId == layer.layerId &&
            cached.source.mapId == layer.mapId &&
            cached.source.region == layer.region &&
            cached.source.floor == layer.floor &&
            cached.source.grayMap === layer.grayMap
        ) return cached
        cached?.close()
        indexedLayer = null

        val keypoints = MatOfKeyPoint()
        val descriptors = Mat()
        val noMask = Mat()
        try {
            detector.detectAndCompute(layer.grayMap, noMask, keypoints, descriptors)
            if (descriptors.empty() || keypoints.toArray().size < minMatches) {
                keypoints.release()
                descriptors.release()
                return null
            }
            return IndexedLayer(layer, keypoints, descriptors).also { indexedLayer = it }
        } catch (_: Exception) {
            keypoints.release()
            descriptors.release()
            return null
        } finally {
            noMask.release()
        }
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        indexedLayer?.close()
        indexedLayer = null
        descriptorMatcher.clear()
        detector.clear()
    }
}
