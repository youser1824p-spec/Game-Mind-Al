// SPDX-License-Identifier: GPL-3.0-only
package ai.gamemind.genshin.vision

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.InputStream
import java.io.IOException
import java.util.zip.ZipInputStream

/** Imports a user-selected ZIP map pack into app-private storage. */
object GenshinMapPackArchiveImporter {
    private const val MAX_COMPRESSED_BYTES = 256L * 1024L * 1024L
    private const val MAX_EXPANDED_BYTES = 256L * 1024L * 1024L
    private const val MAX_ENTRY_BYTES = 128L * 1024L * 1024L
    private const val MAX_ENTRIES = 25
    private class LimitedInputStream(input: InputStream, private val limit: Long) : FilterInputStream(input) {
        private var consumed = 0L
        override fun read(): Int {
            val value = super.read()
            if (value >= 0 && ++consumed > limit) throw IOException("Compressed map archive exceeds the size limit")
            return value
        }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            val count = super.read(buffer, offset, length)
            if (count > 0) {
                consumed += count
                if (consumed > limit) throw IOException("Compressed map archive exceeds the size limit")
            }
            return count
        }
    }

    private val allowedImage = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\\.(png|webp|jpg|jpeg)$", RegexOption.IGNORE_CASE)

    /** Caller owns the returned OpenCV Mats and must close them when no longer needed. */
    @Throws(IOException::class)
    fun importZip(context: Context, source: Uri): GenshinMapAssetLoader.LoadedMapAssets {
        val root = File(context.filesDir, "genshin-map-packs")
        if (!root.exists() && !root.mkdirs()) throw IOException("Cannot create private map storage")
        val staging = File(root, "import-${System.nanoTime()}")
        val active = File(root, "active")
        val backup = File(root, "previous")
        if (!staging.mkdir()) throw IOException("Cannot create map import staging directory")

        var validated: GenshinMapAssetLoader.LoadedMapAssets? = null
        try {
            val input = context.contentResolver.openInputStream(source)
                ?: throw IOException("Cannot open selected ZIP file")
            input.use { raw ->
                val buffer = ByteArray(16 * 1024)
                ZipInputStream(LimitedInputStream(raw, MAX_COMPRESSED_BYTES)).use { zip ->
                    val seen = HashSet<String>()
                    var entryCount = 0
                    var expandedBytes = 0L
                    while (true) {
                        val entry = zip.nextEntry ?: break
                        if (entry.isDirectory) {
                            zip.closeEntry()
                            continue
                        }
                        entryCount++
                        if (entryCount > MAX_ENTRIES) throw IOException("Too many files in map archive")
                        val name = entry.name
                        if ((name != "manifest.json" && !allowedImage.matches(name)) ||
                            name.contains('/') || name.contains('\\') ||
                            name == "." || name == ".." || !seen.add(name)
                        ) throw IOException("Unsupported or duplicate file in map archive")

                        val destination = File(staging, name)
                        FileOutputStream(destination).use { output ->
                            var entryBytes = 0L
                            while (true) {
                                val count = zip.read(buffer)
                                if (count < 0) break
                                if (count == 0) continue
                                entryBytes += count
                                expandedBytes += count
                                if (entryBytes > MAX_ENTRY_BYTES || expandedBytes > MAX_EXPANDED_BYTES) {
                                    throw IOException("Map archive exceeds the import size limit")
                                }
                                output.write(buffer, 0, count)
                            }
                            output.fd.sync()
                        }
                        zip.closeEntry()
                    }
                }
            }
            if (!File(staging, "manifest.json").isFile) {
                throw IOException("Map archive does not contain manifest.json")
            }

            // Decode and validate every layer before replacing the active pack.
            validated = GenshinMapAssetLoader.load(staging)

            if (backup.exists() && !backup.deleteRecursively()) {
                throw IOException("Cannot clear previous map-pack backup")
            }
            if (active.exists() && !active.renameTo(backup)) {
                throw IOException("Cannot preserve the currently installed map pack")
            }
            if (!staging.renameTo(active)) {
                if (backup.exists()) backup.renameTo(active)
                throw IOException("Cannot activate imported map pack")
            }
            backup.deleteRecursively()
            return validated
        } catch (error: Exception) {
            validated?.close()
            staging.deleteRecursively()
            if (error is IOException) throw error
            throw IOException("Map archive import failed", error)
        }
    }
}
