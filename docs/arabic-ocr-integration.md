# Arabic OCR integration decision

Updated: 2026-12-03

## Decision

Use PaddleOCR's Android SDK as the first Arabic OCR prototype, while retaining the existing ML Kit Latin recognizer as a fallback. Do not register an Arabic provider in the app until the real Android backend and model assets are present and tested.

Official references:
- Android deployment: https://www.paddleocr.ai/latest/en/version3.x/inference_deployment/cross_platform/android_deployment.html
- PP-OCRv5 multilingual model list: https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PP-OCRv5/PP-OCRv5_multi_languages.en.md
- OCR model catalogue: https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/OCR.html

## Selected model family

- Text detector: PP-OCRv5 mobile detection model. The published catalogue lists it at approximately 4.7 MB.
- Text recognizer: `arabic_PP-OCRv5_mobile_rec`. The multilingual model list explicitly includes Arabic, Persian, Uyghur, Urdu, Pashto, Kurdish, Sindhi, and Balochi; the catalogue lists the Arabic recognizer at approximately 7.6 MB.
- The detector and recognizer are separate assets. A recognizer alone cannot locate text in a screenshot. The exported Arabic recognizer `inference.yml` is also required because it contains the character dictionary and preprocessing/postprocessing configuration.
- Use the Android SDK's configurable detector and recognizer asset paths; do not assume the demo's default model is Arabic.

## Android integration facts

The official Android deployment sample documents:
- ONNX Runtime Android 1.21.1
- OpenCV 4.5.3
- minSdk 26
- JDK 17
- A standalone `ppocr-sdk` module, with either source-module or AAR integration

This app currently uses minSdk 33 and JDK 17, so the documented minimum SDK/JDK requirements do not block integration. They do not prove ABI compatibility or acceptable performance on the target phone.

## Pinned downloadable assets

The installer pins the official Hugging Face revisions rather than following `main`:

- Detector revision: `df0bd9dee2bc627e80a2a1798ccab35a332e22d6`; SHA-256 `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d`.
- Arabic recognizer revision: `14aaedcd75825982689ecf5cd64ab33ee083215a`; SHA-256 `799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110`.
- Arabic recognizer `inference.yml` at the same revision; SHA-256 `21368419e6c016c31db55d316d59e11c128e1913e6e6fe10287084710043d3a6`.

The installer accepts each file only after its size bound and SHA-256 check pass. The third asset is the recognizer configuration, not a separate raw dictionary file.

## Integration contract for Game Mind

The Arabic backend must return the existing normalized OCR shape:
```js
{
  text: "ابدأ",
  script: "arabic",
  lines: [{
    text: "ابدأ",
    normalizedBox: { left: 0.1, top: 0.2, right: 0.5, bottom: 0.3 }
  }]
}
```

Rules:
1. Coordinates must be normalized against the exact captured bitmap width and height, not the WebView size.
2. Reject missing, inverted, non-finite, or out-of-range boxes.
3. Raw Arabic CTC output may require PaddleOCR's Arabic sequence reversal before RTL box ordering. Apply it only when the backend explicitly sets `textOrder: 'paddle-arabic-ctc-visual'`; providers that already return logical-order Arabic must not be reversed.
4. Keep the current Latin provider available as fallback, but report the actual provider/script used.
5. Keep the agent's tap validation restricted to a validated OCR text box. OCR confidence and button semantics should be added before treating every recognized line as tappable.
6. Do not enable swipe or icon taps as a side effect of adding Arabic OCR.

## Work required before enabling

- Inspect the exact model download sources, licenses, checksums, and redistribution terms.
- Confirm the SDK API accepts the PP-OCRv5 Arabic recognition model with the selected mobile detector.
- Inspect the SDK's transitive dependencies and resolve conflicts with this app's Gradle catalog.
- Check arm64-v8a and x86_64 packaging, native library size, and model storage size.
- Add an Android backend behind a narrow Kotlin interface; keep ML Kit as the existing Latin implementation.
- Verify the actual runtime tensor dimensions, detector DB output layout, recognition input size/normalization, and Arabic character ordering against the exported model's official configuration.
- Add tests for Arabic output normalization, right-to-left text preservation, malformed boxes, and provider fallback.
- Benchmark latency and memory on the actual Android phone before enabling it in normal gameplay.

## Current status

An ONNX Runtime Android dependency and a metadata-only compatibility probe have now been added. After the user explicitly requests model installation, the app downloads and SHA-256 verifies the three pinned assets, opens both ONNX sessions, and checks the detector/recognizer input-output tensor ranks and FLOAT types. The recognizer's first output must be rank-3 CTC, and when its class dimension is static it must equal the parsed Arabic character dictionary size plus the CTC blank class. The probe now also checks the detector input as `[N,3,H,W]`, detector DB map as `[N,1,H,W]`, and recognizer input as `[N,3,48,W]`, allowing only fixed batch 1 or dynamic dimensions where appropriate. The YAML parser also preserves blank sequence entries used to encode a literal space character, so later Arabic CTC class indexes are not shifted. Detector/recognizer inputs and detector output must also match the expected tensor ranks and FLOAT type. This does not run inference, decode text, verify real image orientation, or register an Arabic OCR backend. The current runtime remains Latin-only. No APK has been built.

## Verified upstream Android SDK API (2026-12-03)

The current PaddleOCR Android SDK source was inspected directly, not inferred from the quick-start page.

- Public entry point: `com.paddle.ocr.PaddleOCR`.
- It exposes a suspending factory:
  `PaddleOCR.create(context, config, engineConfig, detModelAssetPath, recModelAssetPath, recConfigAssetPath)`.
- Inference is `suspend fun recognize(bitmap: Bitmap)`; release is `suspend fun release()`.
- The SDK's `ModelConfig` reads the recognition character list from the supplied inference YAML's `PostProcess.character_dict` block. The Arabic training config points to `ppocrv5_arabic_dict.txt`, but the Android SDK needs the exported inference YAML in the exact format it parses, not the training YAML.
- The SDK's result contains quadrilateral points, text, and confidence; the Game Mind adapter must compute an axis-aligned bounding rectangle against the exact source bitmap, reject out-of-bounds coordinates, and normalize it before exposing it to the JavaScript OCR router.
- SDK dependencies are ONNX Runtime Android, OpenCV Android, and Android coroutines. The upstream SDK build currently uses version-catalog aliases, so integration must reconcile those aliases with this app's existing catalog instead of copying its Gradle file blindly.
- The upstream SDK reads the first ONNX output tensor for recognition and decodes it as CTC with shape [batch, time, classes]. The Arabic PP-OCRv5 training configuration uses a MultiHead architecture (CTCHead plus NRTRHead). Therefore the exported Arabic ONNX model's output ordering and shape must be checked before using this SDK unchanged. If the first output is not the CTC tensor, the upstream recognition adapter needs a narrow compatibility fix or the model export must be configured appropriately.

### Compatibility gate

The source inspection confirms that the Android SDK has custom model asset paths and a configurable character dictionary. It does **not** yet prove that the exported Arabic PP-OCRv5 model is drop-in compatible with the SDK's CTC output assumptions. Do not wire or register the backend until these checks pass:

1. Obtain the official PP-OCRv5 mobile detection ONNX, Arabic recognition ONNX, and Arabic inference YAML from their official release locations.
2. Verify model output names, output tensor count, dimensions, and first-output CTC compatibility for the Arabic recognizer.
3. Verify the inference YAML contains the exact `PostProcess.character_dict` list expected by the SDK parser, with character order matching the model.
4. Verify detector output assumptions and quadrilateral coordinate orientation.
5. Record model file sizes, SHA-256 checksums, and model/data license terms before deciding whether to vendor assets or download them on first run.
6. Add a Kotlin adapter only after the SDK source/module and dependency versions are pinned to an immutable upstream commit.

The app's existing Latin ML Kit backend remains the only registered OCR backend until the remaining dictionary/preprocessing checks, full Android compile, and on-device inference pass.

### Preprocessing contract confirmed from the pinned Android SDK source

The Android SDK sources were inspected at PaddleOCR commit `5cf92330404ea5860077b488557bdce2268e980e`:

- Recognition crops are converted BGR → RGB, resized to height 48 while preserving aspect ratio, normalized as `pixel / 127.5 - 1`, and padded to the batch maximum width. The SDK caps recognition width at 3200 pixels. This matches the Arabic inference YAML's `RecResizeImg.image_shape: [3,48,320]` in height/channel terms; the exported ONNX input metadata remains the final authority for the width.
- Detection converts the captured image to BGR by default, scales pixels by `1/255`, and applies channel-wise ImageNet mean/std normalization before producing NCHW.
- The detector postprocessor expects a DB probability map shaped `[N,1,H,W]`, then extracts quadrilateral text boxes.
- The SDK's current `ORTSessionManager` loads model bytes and YAML through Android `assets`; its public custom-path arguments are asset paths, not filesystem paths. Game Mind downloads to app-private files, so integration must patch the manager/config reader to open verified files from `filesDir` (or stage them into a controlled asset-compatible source) rather than passing filesystem paths to the unmodified SDK.
- The Android SDK reads the first output tensor from each ONNX session. The compatibility probe therefore checks the first recognizer output as CTC `[N,T,C]` and the detector's first output as a DB map. This metadata gate is necessary but still does not prove preprocessing or decoded text accuracy.



## Arabic CTC output-order compatibility

The upstream Python `CTCLabelDecode` includes an Arabic-specific `pred_reverse` path. The Android SDK's current Kotlin `CTCDecoder`, however, performs standard CTC collapse and does not apply that reversal itself. These are distinct from sorting detected line boxes right-to-left. Game Mind therefore applies the reversal only when an adapter explicitly marks raw output with `textOrder: 'paddle-arabic-ctc-visual'`; logical-order Arabic from other providers is preserved. Regression tests cover both cases. Sources: https://github.com/PaddlePaddle/PaddleOCR/blob/main/ppocr/postprocess/rec_postprocess.py and https://github.com/PaddlePaddle/PaddleOCR/blob/main/deploy/ppocr-android/ppocr-sdk/src/main/java/com/paddle/ocr/postprocess/CTCDecoder.kt

## PaddleOCR Android SDK vendoring and backend registration

- Vendored the official PaddleOCR Android SDK Kotlin pipeline from upstream commit `5cf92330404ea5860077b488557bdce2268e980e` under `android/app/src/main/java/com/paddle/ocr/`, preserving upstream Apache-2.0 headers and adding the upstream license at `third_party/PaddleOCR-Android-SDK/LICENSE`.
- Added the upstream OpenCV Android dependency (`com.quickbirdstudios:opencv:4.5.3`); ONNX Runtime Android remains pinned at 1.21.1.
- Adapted the SDK model loader and YAML dictionary parser to read the already SHA-256-verified ONNX and `inference.yml` files from the app-private model directory rather than Android assets.
- Added a lazy `PaddleArabicOcrBackend`. Successful explicit installation plus tensor compatibility inspection registers it as `paddle-arabic-ppocrv5`; model sessions are initialized only on the first OCR request. Latin ML Kit remains registered and is not replaced.
- Added a separate user action to select the Arabic backend. Raw PaddleOCR CTC text is marked `paddle-arabic-ctc-visual` so the existing JavaScript normalization applies Arabic decoding order only to this backend.
- This is source integration, not device validation. OpenCV native loading, model inference, Arabic text accuracy, memory use, and screen-to-agent behavior still require Android device testing. No APK has been built.


## Source integration update (2026-12-04) — supersedes earlier «لم تُربط بعد» statements

The source implementation has progressed since the earlier status text in this document:

- The official PaddleOCR Android Kotlin pipeline is vendored under `android/app/src/main/java/com/paddle/ocr/` with its Apache-2.0 license notice preserved.
- The installer downloads and SHA-256 verifies the pinned detector ONNX, Arabic recognizer ONNX, and recognizer `inference.yml` into app-private storage.
- After installation, `ArabicOcrModelCompatibility.inspect(...)` opens the ONNX sessions and checks the expected detector/recognizer tensor contracts. Only after that probe succeeds does the bridge create and register `PaddleArabicOcrBackend`.
- The backend is lazy: model sessions are initialized on the first Arabic OCR request. Latin ML Kit remains a separate backend and is not replaced.
- The user must explicitly request installation and select the Arabic backend. No model download starts automatically.

This is source-level integration, not completed device validation. Actual inference accuracy, image orientation, RAM/thermal use, and complete screen-to-agent behavior remain unverified on the target phone. Do not mark Arabic OCR as device-tested or fully operational yet.

## Live OCR dialogue dictionary bridge (2026-12-08)

- Added `core/genshin-live-ocr-translation.js` as a pure adapter between normalized OCR output and the existing local `dialogue` translation namespace.
- Each recognized line is looked up by its exact visible source text through the existing translation-store `translate(namespace, key, fallback)` contract.
- Unknown lines remain unchanged; this component does not fabricate translations or call a network translation service.
- OCR geometry, provider name, script and text-order metadata are preserved, while the result reports translated and untranslated line counts.
- Regression tests cover exact matches, unknown-text preservation, malformed inputs, empty lines and preservation of normalized boxes.
- This is a tested-source candidate for the next UI wiring step, not yet connected to a live overlay in the app. It requires real imported dialogue entries to show translated game text. No APK or device test has been performed.


## Live OCR dictionary wiring update (2026-12-08)

This section supersedes the earlier statement above that the dictionary bridge was not yet connected to the application OCR path.

- `index.html` now loads `core/genshin-live-ocr-translation.js` after the localization import UI.
- The Genshin screen OCR callback now applies exact `dialogue` namespace lookups before returning OCR results to both the gameplay agent and `window.recognizeGameMindScreen()`.
- The adapter preserves normalized text boxes and provider metadata, so this change does not replace the OCR provider or change the existing calibrated interaction geometry.
- Unknown lines remain in their original language until a matching, authorized dialogue dictionary entry is imported. No machine-generated guess or network translation is introduced.
- Added a wiring regression test checking script load order and both OCR call paths.

The code is now connected to the OCR result path, but this is not a rendered floating overlay: no on-screen translated subtitle panel has been implemented or device-tested. The dictionary still needs real authorized Arabic dialogue entries. CI has not reported a run for the latest commit, so these new tests are not yet confirmed passing. No APK has been built.


## In-app dialogue translation panel (2026-12-08)

- Added `core/genshin-live-ocr-overlay.js` and a manual "read screen and translate" panel to the Genshin page.
- The panel calls the existing `recognizeGameMindScreen()` path, which already applies exact dictionary lookups, then displays each recognized source line beside its Arabic dictionary match when available.
- Unmatched lines remain visible in their source language and are explicitly marked as untranslated. OCR text is inserted with `textContent`, not interpreted as HTML.
- The panel can be hidden and does not alter screen capture, OCR backend selection, voice/TTS, or calibrated game controls.
- Scope limitation: this is an in-app panel in the Game-Mind-Al interface. It is not an Android system-level overlay over the separate Genshin app; that requires a separately permissioned Android overlay implementation and device validation.
- Automated wiring checks were added. Android runtime, live capture and actual game dialogue display remain untested on a device.

## نافذة ترجمة Android العائمة

أضيفت خدمة Android أصلية `GenshinTranslationOverlayService` لعرض النص الأصلي والترجمة التي استخرجها OCR داخل نافذة فوق التطبيقات. لا تبدأ الخدمة تلقائياً: يضغط المستخدم زر «عرض الترجمة فوق اللعبة» داخل لوحة OCR، ثم يمنح إذن «الظهور فوق التطبيقات» من إعدادات Android عند الحاجة، ويضغط الزر مرة أخرى. يمكن إغلاق النافذة من زر الإغلاق داخلها.

ضوابط التنفيذ:
- الخدمة غير مُصدّرة للتطبيقات الأخرى، وتتحقق من `Settings.canDrawOverlays` قبل العرض.
- لا تلتقط الشاشة ولا تقرأ محتوى التطبيقات بنفسها؛ تستقبل فقط النص الذي مرّره المستخدم من لوحة OCR داخل Game-Mind-Al.
- لا تُعرض الترجمة إلا عند ضغط المستخدم على الزر، ولا يتم تشغيلها عند بدء OCR تلقائياً.
- النص محدود الطول ويُعرض عبر عناصر Android النصية، لا عبر HTML.
- الأسطر التي لا تطابق قاموس الترجمة تُوسم «غير مترجم» ولا تُقدّم على أنها ترجمة عربية.
- إذن الظهور فوق التطبيقات منفصل عن إذن التقاط الشاشة؛ يظل التقاط الشاشة خاضعاً لموافقة Android المستقلة.

لم يُجر اختبار فعلي على هاتف Android بعد، ولم يُبنَ APK. يلزم نجاح فحص Kotlin/Android CI وتجربة الإذن والظهور والإغلاق على الجهاز قبل اعتبار الميزة مكتملة.
