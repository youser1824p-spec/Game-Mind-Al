package ai.gamemind.ocr

import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo

/**
 * Performs a metadata-only compatibility gate against the tensor contract used
 * by the pinned PaddleOCR Android SDK. No inference is run and no backend is
 * registered by this probe.
 */
object ArabicOcrModelCompatibility {
    data class Report(
        val detectorInput: List<Long>,
        val detectorOutput: List<Long>,
        val recognizerInput: List<Long>,
        val recognizerOutput: List<Long>,
        val recognizerOutputName: String,
        val characterCount: Int
    )

    fun inspect(models: ArabicOcrModelInstaller.InstalledModels): Report {
        require(models.detector.isFile && models.recognizer.isFile) {
            "ملفات نماذج OCR العربي غير مكتملة"
        }

        // Inspect one ONNX model at a time. Keeping both native sessions open
        // together needlessly raises peak memory during installation.
        fun inspectModel(file: java.io.File): Triple<List<Long>, List<Long>, String> {
            val environment = OrtEnvironment.getEnvironment()
            val options = OrtSession.SessionOptions()
            options.setIntraOpNumThreads(1)
            var session: OrtSession? = null
            try {
                session = environment.createSession(file.absolutePath, options)
                val input = tensorShape(session.inputInfo.values.firstOrNull()?.info, "مدخل النموذج")
                val outputEntry = session.outputInfo.entries.firstOrNull()
                    ?: error("نموذج OCR لا يحتوي على مخرج")
                val output = tensorShape(outputEntry.value.info, "مخرج النموذج")
                return Triple(input, output, outputEntry.key)
            } finally {
                try {
                    session?.close()
                } finally {
                    options.close()
                }
            }
        }

        val (detInput, detOutput, _) = inspectModel(models.detector)
        require(detInput.size == 4 && detInput[0].isBatchDim() &&
            detInput[1] == 3L && detInput[2].isSpatialDim() && detInput[3].isSpatialDim()
        ) {
            "مدخل كاشف النص لا يطابق NCHW مع ثلاث قنوات"
        }
        require(detOutput.size == 4 && detOutput[0].isBatchDim() &&
            detOutput[1] == 1L && detOutput[2].isSpatialDim() && detOutput[3].isSpatialDim()
        ) {
            "مخرج كاشف النص لا يطابق خريطة DB بالشكل [N,1,H,W]"
        }

        val (recInput, recOutput, recOutputName) = inspectModel(models.recognizer)
        require(recInput.size == 4 && recInput[0].isBatchDim() &&
            recInput[1] == 3L && recInput[2] == 48L && recInput[3].isSpatialDim()
        ) {
            "مدخل التعرّف لا يطابق [N,3,48,W] الخاص بنموذج PP-OCRv5"
        }
        require(recOutput.size == 3 && recOutput[0].isBatchDim() &&
            recOutput[1].isSpatialDim() && recOutput[2].isSpatialDim()
        ) {
            "مخرج التعرّف ليس CTC بالشكل [N,T,C]؛ لا يمكن استخدام محلّل SDK الحالي بأمان"
        }
        val characters = parseCharacterDictionary(models.configuration)
        val expectedClasses = characters.size + 1 // CTC blank class at index zero.
        require(recOutput[2] == -1L || recOutput[2] == expectedClasses.toLong()) {
            "عدد فئات مخرج CTC لا يطابق قاموس العربية في inference.yml"
        }

        return Report(
            detectorInput = detInput,
            detectorOutput = detOutput,
            recognizerInput = recInput,
            recognizerOutput = recOutput,
            recognizerOutputName = recOutputName,
            characterCount = characters.size
        )
    }

    private fun Long.isBatchDim(): Boolean = this == -1L || this == 1L

    private fun Long.isSpatialDim(): Boolean = this == -1L || this > 1L

    private fun parseCharacterDictionary(file: java.io.File): List<String> {
        val lines = file.readText(Charsets.UTF_8)
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .lines()
        val postProcessLine = lines.indexOfFirst { it.trim() == "PostProcess:" }
        require(postProcessLine >= 0) { "ملف inference.yml لا يحتوي PostProcess" }
        val postIndent = lines[postProcessLine].takeWhile { it == ' ' }.length
        var dictionaryLine = -1
        for (index in postProcessLine + 1 until lines.size) {
            val line = lines[index]
            val trimmed = line.trim()
            if (trimmed.isEmpty() || trimmed.startsWith("#")) continue
            val indent = line.takeWhile { it == ' ' }.length
            if (indent <= postIndent) break
            if (trimmed == "character_dict:") {
                dictionaryLine = index
                break
            }
        }
        require(dictionaryLine >= 0) { "ملف inference.yml لا يحتوي character_dict" }
        val dictionaryIndent = lines[dictionaryLine].takeWhile { it == ' ' }.length
        val characters = mutableListOf<String>()
        for (index in dictionaryLine + 1 until lines.size) {
            val line = lines[index]
            val indent = line.takeWhile { it == ' ' }.length
            val value = line.substring(indent).trimEnd()
            if (value.isBlank() || value.trimStart().startsWith("#")) continue
            if (indent <= dictionaryIndent) break
            if (!value.startsWith("-")) continue
            // YAML represents a literal space character as an empty sequence scalar ("-  ").
            // Preserve its position in the model vocabulary; dropping it shifts every later CTC class.
            val scalar = value.drop(1).trimStart()
            characters.add(if (scalar.isEmpty()) " " else parseYamlScalar(scalar))
        }
        require(characters.isNotEmpty()) { "قاموس العربية فارغ" }
        if (characters.last() != " ") characters.add(" ")
        return characters
    }

    private fun parseYamlScalar(raw: String): String {
        if (raw.length >= 2 && raw.first() == '\'' && raw.last() == '\'') {
            return raw.substring(1, raw.length - 1).replace("''", "'")
        }
        if (raw.length >= 2 && raw.first() == '"' && raw.last() == '"') {
            return raw.substring(1, raw.length - 1)
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
                .replace("\\n", "\n")
                .replace("\\r", "\r")
                .replace("\\t", "\t")
        }
        return raw
    }

    private fun tensorShape(info: Any?, label: String): List<Long> {
        val tensorInfo = info as? TensorInfo
            ?: error("$label ليس موتر ONNX")
        require(tensorInfo.type == OnnxJavaType.FLOAT) {
            "$label يجب أن يكون من النوع FLOAT"
        }
        val shape = tensorInfo.shape.toList()
        require(shape.isNotEmpty() && shape.none { it == 0L || it < -1L }) {
            "$label يحتوي أبعاداً غير صالحة"
        }
        return shape
    }
}
