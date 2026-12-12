// SPDX-License-Identifier: GPL-3.0-only
package ai.gamemind.genshin.vision

import ai.gamemind.capture.GameMindScreenCaptureService
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import org.json.JSONObject
import org.opencv.android.Utils
import org.opencv.core.Mat
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import java.util.ArrayDeque

/**
 * Native, in-memory bridge from a fresh Android screen-capture JPEG to an
 * unverified minimap localization candidate.
 *
 * The input frame must be the same snapshot whose timestamp and capture-binding
 * generation were observed immediately before and after the caller obtained it.
 * The minimap rectangle is normalized against the captured frame, not CSS pixels.
 *
 * SIFT + affine RANSAC estimates rotation relative to the supplied reference layer.
 * It does not establish geographic north unless that layer's metadata is independently verified.
 * The center exclusion radius must be supplied by a calibrated caller.
 *
 * This class never authorizes game input. Candidate.verified and
 * Candidate.canGuideMovement remain false by construction.
 */
class GenshinMinimapFramePipeline(
    private val featureMatcher: GenshinMinimapFeatureMatcher = GenshinMinimapFeatureMatcher(),
) : Closeable {
    data class MapIdentity(
        val mapId: String,
        val region: String,
        val floor: String,
    )

    data class FrameContext(
        val expectedCaptureGeneration: Long,
        val generationBefore: Long,
        val generationAfter: Long,
        val timestampBeforeMs: Long,
        val timestampAfterMs: Long,
        val nowMs: Long,
        val viewportWidth: Int,
        val viewportHeight: Int,
        val minimapRect: GenshinMinimapFramePreprocessor.RectF,
        val centerExclusionRadiusFraction: Double,
    )

    data class Result(
        val available: Boolean,
        val reason: String,
        val frameCapturedAtMs: Long? = null,
        val captureGeneration: Long? = null,
        val mapIdentity: MapIdentity? = null,
        val candidate: GenshinMinimapFeatureMatcher.Candidate? = null,
        val cameraOrientation: GenshinCameraOrientation.Estimate? = null,
        val cameraOrientationSequence: CameraOrientationSequence? = null,
        val orientationReference: GenshinMinimapFeatureMatcher.ReferenceLayerOrientation? = null,
    ) {
        fun toJson(): String = JSONObject().apply {
            put("available", available)
            put("reason", reason)
            frameCapturedAtMs?.let { put("frameCapturedAtMs", it) }
            captureGeneration?.let { put("captureGeneration", it) }
            mapIdentity?.let {
                put("mapIdentity", JSONObject()
                    .put("mapId", it.mapId)
                    .put("region", it.region)
                    .put("floor", it.floor))
            }
            orientationReference?.let { reference ->
                put("orientationReference", JSONObject().apply {
                    put("coordinateSpaceId", reference.coordinateSpaceId)
                    put("vectorX", reference.vectorX.toDouble())
                    put("vectorY", reference.vectorY.toDouble())
                    put("referenceSource", reference.referenceSource)
                    put("calibrationId", reference.calibrationId)
                    put("verificationMethod", reference.verificationMethod)
                    reference.recordedAtUtc?.let { put("recordedAtUtc", it) }
                    put("verified", false)
                    put("usableForNorthAlignment", false)
                    put("canGuideMovement", false)
                })
            }
            cameraOrientation?.let { orientation ->
                put("cameraOrientation", JSONObject().apply {
                    put("available", orientation.available)
                    orientation.angleDegrees?.let { put("angleDegrees", it.toDouble()) }
                    put("peakScore", orientation.peakScore)
                    put("verified", false)
                    put("cameraRotationVerified", false)
                    put("facingDirectionAvailable", false)
                    put("playerIdentityVerified", false)
                    put("canGuideMovement", false)
                    orientation.reason?.let { put("reason", it) }
                    cameraOrientationSequence?.let { sequence ->
                        put("temporal", JSONObject().apply {
                            put("available", sequence.available)
                            put("frameCount", sequence.frameCount)
                            put("firstFrameCapturedAtMs", sequence.firstFrameCapturedAtMs)
                            put("lastFrameCapturedAtMs", sequence.lastFrameCapturedAtMs)
                            put("netRotationDegrees", sequence.netRotationDegrees.toDouble())
                            put("medianPeakScore", sequence.medianPeakScore)
                            put("reason", sequence.reason)
                        })
                    }
                })
            }
            candidate?.let { item ->
                put("candidate", JSONObject().apply {
                    put("available", item.available)
                    put("verified", false)
                    put("canGuideMovement", false)
                    put("mapId", item.mapId)
                    put("region", item.region)
                    put("floor", item.floor)
                    put("layerId", item.layerId)
                    item.x?.let { put("x", it.toDouble()) }
                    item.y?.let { put("y", it.toDouble()) }
                    item.rotationDegrees?.let { put("rotationDegrees", it.toDouble()) }
                    item.scale?.let { put("scale", it.toDouble()) }
                    put("confidence", item.confidence)
                    put("matches", item.matches)
                    put("inliers", item.inliers)
                    put("reason", item.reason)
                })
            }
        }.toString()
    }

    @Volatile
    private var closed = false

    private data class CandidateSample(
        val capturedAtMs: Long,
        val captureGeneration: Long,
        val identity: MapIdentity,
        val candidate: GenshinMinimapFeatureMatcher.Candidate,
    )

    data class CameraOrientationSequence(
        val available: Boolean,
        val frameCount: Int,
        val firstFrameCapturedAtMs: Long,
        val lastFrameCapturedAtMs: Long,
        val netRotationDegrees: Float,
        val medianPeakScore: Int,
        val reason: String,
    )

    private data class CameraOrientationSample(
        val capturedAtMs: Long,
        val captureGeneration: Long,
        val identity: MapIdentity,
        val estimate: GenshinCameraOrientation.Estimate,
    )

    private val recentCandidates = ArrayDeque<CandidateSample>()
    private val recentCameraOrientations = ArrayDeque<CameraOrientationSample>()

    @Synchronized
    fun analyze(
        snapshot: GameMindScreenCaptureService.NativeJpegFrameSnapshot,
        context: FrameContext,
        identity: MapIdentity,
        assets: GenshinMapAssetLoader.LoadedMapAssets,
    ): Result {
        fun unavailable(reason: String) = Result(
            available = false,
            reason = reason,
            frameCapturedAtMs = snapshot.capturedAtMs,
            captureGeneration = context.expectedCaptureGeneration,
            mapIdentity = identity,
        )

        if (closed) return unavailable("pipeline_closed")
        if (snapshot.jpeg.isEmpty() || snapshot.jpeg.size > MAX_JPEG_BYTES) {
            return unavailable("invalid_frame_bytes")
        }
        if (context.expectedCaptureGeneration < 0L ||
            context.generationBefore != context.expectedCaptureGeneration ||
            context.generationAfter != context.expectedCaptureGeneration ||
            context.timestampBeforeMs <= 0L ||
            context.timestampBeforeMs != snapshot.capturedAtMs ||
            context.timestampAfterMs != snapshot.capturedAtMs ||
            context.nowMs < snapshot.capturedAtMs ||
            context.nowMs - snapshot.capturedAtMs > MAX_FRAME_AGE_MS
        ) return unavailable("stale_or_changed_capture_context")

        if (identity.mapId.isBlank() || identity.mapId.length > 80 ||
            identity.region.isBlank() || identity.region.length > 80 ||
            identity.floor.isBlank() || identity.floor.length > 40 ||
            assets.mapId != identity.mapId
        ) return unavailable("map_identity_mismatch")
        if (context.viewportWidth <= context.viewportHeight || context.viewportHeight <= 0) {
            return unavailable("invalid_landscape_viewport")
        }
        if (!context.centerExclusionRadiusFraction.isFinite() ||
            context.centerExclusionRadiusFraction !in 0.05..0.24
        ) return unavailable("center_exclusion_radius_not_calibrated")

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(snapshot.jpeg, 0, snapshot.jpeg.size, bounds)
        val width = bounds.outWidth
        val height = bounds.outHeight
        if (width < MIN_FRAME_EDGE || height < MIN_FRAME_EDGE ||
            width > MAX_FRAME_EDGE || height > MAX_FRAME_EDGE ||
            width.toLong() * height.toLong() > MAX_FRAME_PIXELS
        ) return unavailable("unsupported_frame_dimensions")

        val frameAspect = width.toDouble() / height.toDouble()
        val viewportAspect = context.viewportWidth.toDouble() / context.viewportHeight.toDouble()
        if (!frameAspect.isFinite() || !viewportAspect.isFinite() ||
            kotlin.math.abs(frameAspect - viewportAspect) > MAX_ASPECT_DELTA
        ) return unavailable("frame_viewport_aspect_mismatch")

        val bitmap = BitmapFactory.decodeByteArray(
            snapshot.jpeg,
            0,
            snapshot.jpeg.size,
            BitmapFactory.Options().apply {
                inPreferredConfig = Bitmap.Config.ARGB_8888
                inMutable = false
            },
        ) ?: return unavailable("frame_decode_failed")

        val rgba = Mat()
        val bgr = Mat()
        try {
            if (bitmap.width != width || bitmap.height != height) {
                return unavailable("frame_dimensions_changed_during_decode")
            }
            Utils.bitmapToMat(bitmap, rgba)
            if (rgba.empty() || rgba.channels() != 4) {
                return unavailable("frame_color_decode_failed")
            }
            Imgproc.cvtColor(rgba, bgr, Imgproc.COLOR_RGBA2BGR)

            val prepared = GenshinMinimapFramePreprocessor.prepare(
                fullFrameBgr = bgr,
                normalizedRect = context.minimapRect,
                // Rotation is estimated by SIFT/RANSAC against the reference layer.
                rotationDegrees = 0.0,
                centerExclusionRadiusFraction = context.centerExclusionRadiusFraction,
            )
            prepared.use {
                val referenceLayers = assets.layers.map { layer ->
                    GenshinMinimapFeatureMatcher.ReferenceLayer(
                        layerId = layer.layerId,
                        mapId = layer.mapId,
                        region = layer.region,
                        floor = layer.floor,
                        scale = layer.scale,
                        top = layer.top,
                        left = layer.left,
                        grayMap = layer.grayMap,
                        orientationReference = layer.orientationReference?.let { reference ->
                            GenshinMinimapFeatureMatcher.ReferenceLayerOrientation(
                                coordinateSpaceId = reference.coordinateSpaceId,
                                vectorX = reference.vectorX,
                                vectorY = reference.vectorY,
                                referenceSource = reference.referenceSource,
                                calibrationId = reference.calibrationId,
                                verificationMethod = reference.verificationMethod,
                                recordedAtUtc = reference.recordedAtUtc,
                                verified = false,
                            )
                        },
                    )
                }
                // Camera-sector tracking is independent of map-position matching:
                // a failed player-position candidate must not suppress fresh camera evidence.
                val cameraOrientation = GenshinCameraOrientation.estimate(it.minimapBgr)
                val cameraSequence = recordCameraOrientationFrame(
                    cameraOrientation,
                    snapshot.capturedAtMs,
                    context.expectedCaptureGeneration,
                    identity,
                )
                val candidate = featureMatcher.match(
                    minimapBgr = it.minimapBgr,
                    minimapMask = it.minimapMask,
                    layers = referenceLayers,
                    expectedMapId = identity.mapId,
                    expectedRegion = identity.region,
                    expectedFloor = identity.floor,
                )
                if (!candidate.available) {
                    recentCandidates.clear()
                    return unavailable(candidate.reason).copy(
                        cameraOrientation = cameraOrientation,
                        cameraOrientationSequence = cameraSequence,
                    )
                }
                val consensus = recordCandidateFrame(
                    candidate,
                    snapshot.capturedAtMs,
                    context.expectedCaptureGeneration,
                    identity,
                ) ?: return unavailable("collecting_three_frame_position_consensus").copy(
                    cameraOrientation = cameraOrientation,
                    cameraOrientationSequence = cameraSequence,
                )
                return Result(
                    available = true,
                    reason = "stable_but_unverified_multi_frame_candidate",
                    frameCapturedAtMs = snapshot.capturedAtMs,
                    captureGeneration = context.expectedCaptureGeneration,
                    mapIdentity = identity,
                    candidate = consensus,
                    orientationReference = referenceLayers.firstOrNull { it.layerId == consensus.layerId }?.orientationReference,
                    cameraOrientation = cameraOrientation,
                    cameraOrientationSequence = cameraSequence,
                )
            }
        } catch (_: Exception) {
            return unavailable("minimap_frame_analysis_failed")
        } finally {
            rgba.release()
            bgr.release()
            bitmap.recycle()
        }
    }

    private fun recordCameraOrientationFrame(
        estimate: GenshinCameraOrientation.Estimate,
        capturedAtMs: Long,
        captureGeneration: Long,
        identity: MapIdentity,
    ): CameraOrientationSequence? {
        if (!estimate.available || estimate.angleDegrees == null ||
            !estimate.angleDegrees.isFinite() || estimate.angleDegrees !in 0f..359.999f ||
            estimate.peakScore <= 0
        ) {
            recentCameraOrientations.clear()
            return null
        }
        val previous = recentCameraOrientations.lastOrNull()
        if (previous != null && (
            previous.identity != identity ||
            previous.captureGeneration != captureGeneration ||
            capturedAtMs <= previous.capturedAtMs ||
            capturedAtMs - previous.capturedAtMs > MAX_CAMERA_SEQUENCE_GAP_MS
        )) recentCameraOrientations.clear()
        if (recentCameraOrientations.lastOrNull()?.capturedAtMs == capturedAtMs) return null

        recentCameraOrientations.addLast(
            CameraOrientationSample(capturedAtMs, captureGeneration, identity, estimate)
        )
        while (recentCameraOrientations.size > CAMERA_SEQUENCE_FRAME_COUNT) {
            recentCameraOrientations.removeFirst()
        }
        val samples = recentCameraOrientations.toList()
        if (samples.size < CAMERA_SEQUENCE_FRAME_COUNT ||
            samples.last().capturedAtMs - samples.first().capturedAtMs > MAX_CAMERA_SEQUENCE_WINDOW_MS
        ) return null

        var netRotation = 0f
        for (index in 1 until samples.size) {
            val before = samples[index - 1].estimate.angleDegrees ?: return null
            val after = samples[index].estimate.angleDegrees ?: return null
            val delta = ((after - before + 540f) % 360f) - 180f
            if (!delta.isFinite() || kotlin.math.abs(delta) > MAX_CAMERA_STEP_DEGREES) {
                recentCameraOrientations.clear()
                recentCameraOrientations.addLast(
                    CameraOrientationSample(capturedAtMs, captureGeneration, identity, estimate)
                )
                return null
            }
            netRotation += delta
        }
        val scores = samples.map { it.estimate.peakScore }.sorted()
        return CameraOrientationSequence(
            available = true,
            frameCount = samples.size,
            firstFrameCapturedAtMs = samples.first().capturedAtMs,
            lastFrameCapturedAtMs = samples.last().capturedAtMs,
            netRotationDegrees = netRotation,
            medianPeakScore = scores[scores.size / 2],
            reason = "three_fresh_same_map_same_generation_frames_diagnostic_only",
        )
    }

    private fun recordCandidateFrame(
        candidate: GenshinMinimapFeatureMatcher.Candidate,
        capturedAtMs: Long,
        captureGeneration: Long,
        identity: MapIdentity,
    ): GenshinMinimapFeatureMatcher.Candidate? {
        val previous = recentCandidates.lastOrNull()
        if (previous != null && (
            previous.identity != identity ||
            previous.captureGeneration != captureGeneration ||
            capturedAtMs <= previous.capturedAtMs ||
            capturedAtMs - previous.capturedAtMs > MAX_CONSENSUS_GAP_MS
        )) recentCandidates.clear()

        if (recentCandidates.lastOrNull()?.capturedAtMs == capturedAtMs) {
            return null
        }
        recentCandidates.addLast(
            CandidateSample(capturedAtMs, captureGeneration, identity, candidate)
        )
        while (recentCandidates.size > CONSENSUS_FRAME_COUNT) recentCandidates.removeFirst()
        val samples = recentCandidates.toList()
        if (samples.size < CONSENSUS_FRAME_COUNT) return null
        if (samples.last().capturedAtMs - samples.first().capturedAtMs > MAX_CONSENSUS_WINDOW_MS) {
            recentCandidates.clear()
            recentCandidates.addLast(
                CandidateSample(capturedAtMs, captureGeneration, identity, candidate)
            )
            return null
        }

        val candidates = samples.map { it.candidate }
        if (candidates.any {
            !it.available || it.layerId != candidate.layerId ||
                it.mapId != identity.mapId || it.region != identity.region ||
                it.floor != identity.floor || it.x == null || it.y == null ||
                it.rotationDegrees == null || it.scale == null
        }) {
            recentCandidates.clear()
            return null
        }
        val coordinates = candidates.map { it.x!! to it.y!! }
        for (i in coordinates.indices) {
            for (j in i + 1 until coordinates.size) {
                if (kotlin.math.hypot(
                    (coordinates[i].first - coordinates[j].first).toDouble(),
                    (coordinates[i].second - coordinates[j].second).toDouble(),
                ) > MAX_POSITION_SPREAD) {
                    recentCandidates.clear()
                    recentCandidates.addLast(
                        CandidateSample(capturedAtMs, captureGeneration, identity, candidate)
                    )
                    return null
                }
                val angleDelta = kotlin.math.abs(
                    ((candidates[i].rotationDegrees!! - candidates[j].rotationDegrees!! + 540f) % 360f) - 180f
                )
                if (angleDelta > MAX_ROTATION_SPREAD_DEGREES) {
                    recentCandidates.clear()
                    recentCandidates.addLast(
                        CandidateSample(capturedAtMs, captureGeneration, identity, candidate)
                    )
                    return null
                }
                val scaleA = candidates[i].scale!!
                val scaleB = candidates[j].scale!!
                val scaleRatio = maxOf(scaleA, scaleB) / minOf(scaleA, scaleB)
                if (!scaleRatio.isFinite() || scaleRatio > MAX_SCALE_RATIO) {
                    recentCandidates.clear()
                    recentCandidates.addLast(
                        CandidateSample(capturedAtMs, captureGeneration, identity, candidate)
                    )
                    return null
                }
            }
        }
        val sortedX = coordinates.map { it.first }.sorted()
        val sortedY = coordinates.map { it.second }.sorted()
        return candidate.copy(
            x = sortedX[sortedX.size / 2],
            y = sortedY[sortedY.size / 2],
            confidence = candidates.map { it.confidence }.average(),
            reason = "stable_three_frame_candidate_still_unverified",
        )
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        recentCandidates.clear()
        recentCameraOrientations.clear()
        featureMatcher.close()
    }

    private companion object {
        const val MAX_JPEG_BYTES = 16 * 1024 * 1024
        const val MIN_FRAME_EDGE = 240
        const val MAX_FRAME_EDGE = 8192
        const val MAX_FRAME_PIXELS = 12_000_000L
        const val MAX_FRAME_AGE_MS = 1_500L
        const val MAX_ASPECT_DELTA = 0.12
        const val CONSENSUS_FRAME_COUNT = 3
        const val MAX_CONSENSUS_GAP_MS = 400L
        const val MAX_CONSENSUS_WINDOW_MS = 750L
        const val MAX_POSITION_SPREAD = 30.0
        const val MAX_ROTATION_SPREAD_DEGREES = 10f
        const val MAX_SCALE_RATIO = 1.25f
        const val CAMERA_SEQUENCE_FRAME_COUNT = 3
        const val MAX_CAMERA_SEQUENCE_GAP_MS = 400L
        const val MAX_CAMERA_SEQUENCE_WINDOW_MS = 750L
        const val MAX_CAMERA_STEP_DEGREES = 90f
    }
}
