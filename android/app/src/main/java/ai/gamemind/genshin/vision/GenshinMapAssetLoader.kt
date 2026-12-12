// SPDX-License-Identifier: GPL-3.0-only
package ai.gamemind.genshin.vision

import org.json.JSONObject
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.imgcodecs.Imgcodecs
import java.io.Closeable
import java.io.File
import java.io.IOException

/**
 * Loads user-supplied minimap layers from an app-private directory.
 * The returned object owns its Mats and must be closed by the caller.
 */
object GenshinMapAssetLoader {
    private const val MANIFEST_NAME = "manifest.json"
    private const val MAX_MANIFEST_BYTES = 64L * 1024L
    private const val MAX_IMAGE_BYTES = 128L * 1024L * 1024L
    private const val MAX_LAYERS = 12
    private const val MAX_IMAGE_EDGE = 4096
    private const val MAX_TOTAL_PIXELS = 12_000_000L
    private val imageName = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\\.(png|webp|jpg|jpeg)$", RegexOption.IGNORE_CASE)

    class LoadedMapAssets internal constructor(
        val mapId: String,
        val layers: List<GenshinMinimapTemplateMatcher.MapLayer>,
    ) : Closeable {
        override fun close() {
            layers.forEach { layer ->
                layer.colorMap.release()
                layer.grayMap.release()
            }
        }
    }

    /** All image paths must be plain filenames directly inside [directory]. */
    @Throws(IOException::class)
    fun load(directory: File): LoadedMapAssets {
        val root = directory.canonicalFile
        if (!root.isDirectory) throw IOException("Map asset directory does not exist")

        val manifest = File(root, MANIFEST_NAME).canonicalFile
        if (manifest.parentFile != root || !manifest.isFile ||
            manifest.length() !in 1L..MAX_MANIFEST_BYTES
        ) throw IOException("Missing or oversized map manifest")

        val document = try {
            JSONObject(manifest.readText(Charsets.UTF_8))
        } catch (error: Exception) {
            throw IOException("Invalid map manifest JSON", error)
        }
        if (document.optInt("schemaVersion", -1) != 1) {
            throw IOException("Unsupported map manifest schema")
        }
        val mapId = document.optString("mapId", "").trim()
        if (mapId.isEmpty() || mapId.length > 80) throw IOException("Invalid mapId")
        val entries = document.optJSONArray("layers")
            ?: throw IOException("Manifest layers array is missing")
        if (entries.length() !in 1..MAX_LAYERS) {
            throw IOException("Manifest must contain between 1 and $MAX_LAYERS layers")
        }

        val loaded = ArrayList<GenshinMinimapTemplateMatcher.MapLayer>(entries.length())
        val usedLayerIds = HashSet<String>()
        val usedFiles = HashSet<String>()
        var totalPixels = 0L
        try {
            for (index in 0 until entries.length()) {
                val entry = entries.optJSONObject(index)
                    ?: throw IOException("Invalid layer entry at index $index")
                val layerId = entry.optString("layerId", "").trim()
                val region = entry.optString("region", "").trim()
                val floor = entry.optString("floor", "").trim()
                val scale = entry.optDouble("scale", Double.NaN).toFloat()
                val top = entry.optDouble("top", Double.NaN).toFloat()
                val left = entry.optDouble("left", Double.NaN).toFloat()
                if (layerId.isEmpty() || layerId.length > 80 ||
                    region.isEmpty() || region.length > 80 ||
                    floor.isEmpty() || floor.length > 40 ||
                    !usedLayerIds.add(layerId) ||
                    !scale.isFinite() || scale <= 0f ||
                    !top.isFinite() || !left.isFinite()
                ) throw IOException("Invalid or duplicate metadata for layer $index")

                val orientationReference = parseOrientationReference(entry, layerId)
                val colorFile = resolveImage(root, entry.optString("colorFile", ""))
                val grayFile = resolveImage(root, entry.optString("grayFile", ""))
                if (colorFile == grayFile ||
                    !usedFiles.add(colorFile.name) ||
                    !usedFiles.add(grayFile.name)
                ) throw IOException("Duplicate image reference in layer $layerId")

                val color = Imgcodecs.imread(colorFile.absolutePath, Imgcodecs.IMREAD_COLOR)
                if (color.empty() || color.type() != CvType.CV_8UC3) {
                    color.release()
                    throw IOException("Could not decode color image for layer $layerId")
                }
                val gray = Imgcodecs.imread(grayFile.absolutePath, Imgcodecs.IMREAD_GRAYSCALE)
                if (gray.empty() || gray.type() != CvType.CV_8UC1 ||
                    gray.rows() != color.rows() || gray.cols() != color.cols()
                ) {
                    color.release()
                    gray.release()
                    throw IOException("Color/gray image dimensions do not match for layer $layerId")
                }

                val width = color.cols()
                val height = color.rows()
                val pixels = width.toLong() * height.toLong()
                if (width < 260 || height < 260 ||
                    width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE ||
                    totalPixels + pixels > MAX_TOTAL_PIXELS
                ) {
                    color.release()
                    gray.release()
                    throw IOException("Map image dimensions exceed the supported memory budget")
                }
                totalPixels += pixels
                loaded += GenshinMinimapTemplateMatcher.MapLayer(
                    layerId = layerId,
                    mapId = mapId,
                    region = region,
                    floor = floor,
                    scale = scale,
                    top = top,
                    left = left,
                    colorMap = color,
                    grayMap = gray,
                    orientationReference = orientationReference,
                )
            }
            return LoadedMapAssets(mapId, loaded.toList())
        } catch (error: Exception) {
            loaded.forEach { layer ->
                layer.colorMap.release()
                layer.grayMap.release()
            }
            if (error is IOException) throw error
            throw IOException("Could not load map assets", error)
        }
    }

    /** Parses optional provenance metadata; a manifest cannot self-certify it. */
    private fun parseOrientationReference(
        entry: JSONObject,
        layerId: String,
    ): GenshinMinimapTemplateMatcher.OrientationReference? {
        if (!entry.has("orientationReference") || entry.isNull("orientationReference")) return null
        val value = entry.optJSONObject("orientationReference")
            ?: throw IOException("Invalid orientation reference for layer $layerId")
        val coordinateSpaceId = value.optString("coordinateSpaceId", "").trim()
        val vectorX = value.optDouble("vectorX", Double.NaN).toFloat()
        val vectorY = value.optDouble("vectorY", Double.NaN).toFloat()
        val referenceSource = value.optString("referenceSource", "").trim()
        val calibrationId = value.optString("calibrationId", "").trim()
        val verificationMethod = value.optString("verificationMethod", "").trim()
        val recordedAtUtc = value.optString("recordedAtUtc", "").trim().ifEmpty { null }
        val magnitude = kotlin.math.hypot(vectorX.toDouble(), vectorY.toDouble())
        if (coordinateSpaceId.isEmpty() || coordinateSpaceId.length > 120 ||
            !vectorX.isFinite() || !vectorY.isFinite() ||
            magnitude !in 0.95..1.05 ||
            referenceSource.isEmpty() || referenceSource.length > 500 ||
            calibrationId.isEmpty() || calibrationId.length > 120 ||
            verificationMethod.isEmpty() || verificationMethod.length > 160 ||
            (recordedAtUtc != null && recordedAtUtc.length > 80)
        ) throw IOException("Invalid orientation reference metadata for layer $layerId")
        return GenshinMinimapTemplateMatcher.OrientationReference(
            coordinateSpaceId = coordinateSpaceId,
            vectorX = vectorX,
            vectorY = vectorY,
            referenceSource = referenceSource,
            calibrationId = calibrationId,
            verificationMethod = verificationMethod,
            recordedAtUtc = recordedAtUtc,
            verified = false,
        )
    }

    private fun resolveImage(root: File, name: String): File {
        if (!imageName.matches(name)) throw IOException("Invalid map image filename")
        val file = File(root, name).canonicalFile
        if (file.parentFile != root || !file.isFile ||
            file.length() !in 1L..MAX_IMAGE_BYTES
        ) throw IOException("Map image is missing or exceeds the file size limit")
        return file
    }
}
