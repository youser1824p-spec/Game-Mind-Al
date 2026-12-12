# On-device vision research

Updated: 2026-12-04

## Current gap

The gameplay runtime currently obtains a screenshot frame and OCR text with normalized text boxes. It does not yet pass the screenshot pixels into the local language model. Therefore it cannot reliably understand game icons, non-text controls, scene objects, or visual state. Do not enable taps on guessed icon locations.

## Existing components already in the project

- Android MediaProjection capture provides the latest frame in memory.
- ML Kit handles Latin OCR; the optional PaddleOCR Arabic backend is integrated in source and has explicit model installation and ONNX compatibility checks.
- `core/game-agent-runtime.js` currently builds a text-only perception object from OCR lines and sends it to the text generation provider.
- The action validator intentionally blocks movement and camera actions in OCR-only mode. Keep this restriction until visual perception is actually wired, tested, and validated.

## Ready-made vision options reviewed

### 1. llama.cpp multimodal runtime (preferred integration direction)

The repository already pins llama.cpp at `d4adfb478e8f217a971686ed37a8cedd7c9cc7dd`. At that exact source revision:

- `tools/mtmd` exists and builds the `mtmd` CMake library target.
- The public `mtmd.h` API can initialize a multimodal projector from a separate `mmproj` GGUF file alongside the text model, create an image bitmap from RGB data, tokenize text/image parts, and encode image chunks.
- `mtmd-helper.h` provides `mtmd_helper_eval_chunks()` to evaluate text and media chunks into a llama context.
- The API header explicitly labels the interface experimental and subject to breaking changes.
- The upstream Android `llama.android` sample currently exposes text-only `InferenceEngine` operations (`loadModel`, `setSystemPrompt`, `sendUserPrompt`); it does not expose an image-input method. The current Game-Mind-Al bridge is based on that text-only API.

This is the best architectural fit because it reuses the existing local GGUF engine rather than introducing another inference runtime. However, it is **not** a drop-in Kotlin feature. It needs a JNI extension that loads and owns the matching mmproj context, accepts a bounded screenshot byte buffer, converts it to RGB, evaluates multimodal chunks in the same llama context, and safely releases the vision context with the text model. The existing text-only chat state and cancellation lifecycle must remain correct.

Official upstream references:
- https://github.com/ggml-org/llama.cpp/blob/d4adfb478e8f217a971686ed37a8cedd7c9cc7dd/tools/mtmd/README.md
- https://github.com/ggml-org/llama.cpp/blob/d4adfb478e8f217a971686ed37a8cedd7c9cc7dd/tools/mtmd/mtmd.h
- https://github.com/ggml-org/llama.cpp/blob/d4adfb478e8f217a971686ed37a8cedd7c9cc7dd/tools/mtmd/mtmd-helper.h
- https://github.com/ggml-org/llama.cpp/blob/d4adfb478e8f217a971686ed37a8cedd7c9cc7dd/examples/llama.android/lib/src/main/java/com/arm/aichat/InferenceEngine.kt

### 2. Small ready-made model for a first smoke test

**SmolVLM-256M-Instruct GGUF** is the smallest official ggml-org candidate found in this review:

- Main Q8_0 GGUF: 175 MB.
- Matching Q8_0 mmproj: 104 MB.
- Both files are required for image input.
- Model card lists Apache-2.0.
- It is a general image-language model, not a Genshin/game-UI specialist. Its ability to locate small game icons or distinguish actionable controls is not established.

Official model and file listing:
- https://huggingface.co/ggml-org/SmolVLM-256M-Instruct-GGUF
- https://huggingface.co/ggml-org/SmolVLM-256M-Instruct-GGUF/tree/main

Decision: use this only as a low-cost initial compatibility/smoke-test candidate after JNI image input exists. Do not treat its answer as permission to tap or move.

### 3. ML Kit Object Detection

Official Android guide: https://developers.google.com/ml-kit/vision/object-detection/android

- On-device object detection and tracking is available for Android.
- General detection returns a small set of generic object regions and optional coarse classifications; it does not provide a Genshin-specific UI/icon vocabulary.
- A custom bundled model can be used with the custom object detector, but a suitable labeled game-UI dataset and trained model are still required.

Assessment: potentially useful as an optional region proposal tool, but not a complete game-screen interpreter. Do not add it as if it solves game understanding.

### 4. MediaPipe Tasks Vision

Official guide: https://developers.google.com/edge/mediapipe/solutions/tasks

- Provides on-device task pipelines with CPU/GPU execution.
- A task file and a model trained for the required labels are still necessary.
- It is not a universal game-screen interpreter.

Assessment: keep as a later alternative if a suitable game-specific detector is identified. Avoid adding a dependency before choosing the model and measuring memory/latency on the target phone.

## Exact Android CMake wiring found at the pinned llama.cpp revision

A direct source inspection of the pinned top-level `CMakeLists.txt` and Android sample files confirms the following:

- The pinned top-level CMake declares `LLAMA_BUILD_MTMD` (default OFF). When enabled and the full tools/common combination is not already building it, CMake adds `tools/mtmd`.
- The Android library's `src/main/cpp/CMakeLists.txt` currently adds the llama.cpp root as `build-llama`, then links the `ai-chat` shared library against `llama` and `llama-common`. It does not currently link `mtmd`.
- The Android library's `build.gradle.kts` currently sets `LLAMA_BUILD_COMMON=ON`, `LLAMA_BUILD_APP=OFF`, and `GGML_BACKEND_DL=ON`, but does not set `LLAMA_BUILD_MTMD`.
- Therefore the minimal native build change is not merely a new Kotlin method: the Android library CMake configuration must enable `LLAMA_BUILD_MTMD=ON`, and the JNI shared target must link the resulting `mtmd` target and include the `tools/mtmd` headers.
- Both Android build files are inside the pinned `llama.cpp` git submodule, not in the Game-Mind-Al superproject. A durable change requires maintaining a small fork/patch of that submodule or another reproducible patch-application step. Editing only the superproject's app module will not modify the submodule's existing native target.
- The Android library Gradle configuration currently filters ABIs to `arm64-v8a` and `x86_64`. This is an upstream build configuration fact, not confirmation of the user's device ABI. The app's runtime ABI probe remains necessary before choosing packaged native libraries.

This submodule change is now implemented reproducibly by `scripts/apply-llama-mtmd-patch.sh`. The script checks the exact pinned revision, applies idempotent source edits to the Android Gradle/CMake files, and verifies all three required settings: `LLAMA_BUILD_MTMD=ON`, the `tools/mtmd` include path, and the `mtmd` link target. The obsolete malformed patch file has been removed.

CI verification on 2026-12-04: workflow run [47252994585](https://github.com/dark67fjk-byte/Game-Mind-Al/actions/runs/47252994585) completed successfully. Its log confirms the script applied and verified the edits, then Gradle compiled Kotlin and completed `:llamaRuntime:externalNativeBuildDebug`. CMake configured and built both `arm64-v8a` and `x86_64`; the run ended with `BUILD SUCCESSFUL`. This verifies native build wiring only, not image inference or a device test. The next engineering step is the matching mmproj lifecycle and serialized image-input JNI path; do not enable visual actions until that path is separately tested.

## JNI lifecycle constraints confirmed from the pinned Android sample

The pinned Android sample's `ai_chat.cpp` keeps the model, context, batch, sampler, chat history, and token positions in process-global static variables. Its JNI entry points operate on that shared state. The sample does not expose an image-processing entry point or an explicit per-request context object.

Consequences for Game-Mind-Al:

- Do not call text generation and image evaluation concurrently against the same context. The future JNI layer must serialize all inference operations through one native mutex or a single-threaded inference queue.
- The mmproj handle must be owned alongside the currently loaded text model/context and released before the model is unloaded or replaced.
- A failed mmproj load must leave the text-only model usable; it must not partially replace or invalidate the existing inference state.
- Cancellation and stop must be cooperative at the inference-task boundary. Do not free the llama context while an image or text evaluation is still executing.
- The Android sample currently supports only arm64-v8a and x86_64 in its Gradle ABI filters. Device ABI discovery is still required; do not assume the phone supports either one based only on its Android version.

These are source-derived lifecycle constraints, not implemented functionality. The app remains text-only until the native changes are built and verified.

## Integration plan

1. Keep the current safe OCR-only action gate unchanged.
2. Add optional mmproj file selection/import separately from the text GGUF, with matching-model validation and app-private storage.
3. **Completed in source and CI:** enable `LLAMA_BUILD_MTMD`, add the `tools/mtmd` include path, and link the `mtmd` target in the pinned Android native module. CI built the native target for arm64-v8a and x86_64.
4. Add JNI lifecycle methods for loading/unloading the matching vision projector and a bounded image-input method. Reuse the current screen-capture frame; do not persist a screenshot history.
5. Add a Kotlin/JavaScript provider method that passes one selected frame and a structured visual-analysis prompt to the native engine.
6. Return structured observations with confidence and normalized regions. Reject malformed, out-of-bounds, or low-confidence results.
7. Keep all movement, camera, combat, and other non-text actions disabled until a separate game-specific validation layer and user-approved test mode exist.
8. Benchmark image encoding latency, inference latency, peak RAM, thermal behavior, and accuracy on the actual Android phone.
9. Only after the vision path passes device tests, consider adding labeled game-specific UI examples and controlled action mapping.

## Current decision and status

- Preferred engine path: existing llama.cpp plus its `libmtmd` multimodal library.
- First model candidate: official SmolVLM-256M-Instruct Q8_0 with its matching Q8_0 mmproj.
- The `mtmd` library is now included in the Android native build and CI compilation passed for arm64-v8a and x86_64. No mmproj model or image-input JNI method has been added to Game-Mind-Al yet.
- The current Android JNI bridge remains text-only; successful compilation of `mtmd` does not yet provide image inference. The native multimodal API is experimental and requires a careful integration.
- No generic object detector is being added without a suitable game-specific model.
- OCR-only safety restrictions remain in force. No icon-based or guessed-coordinate actions are enabled.
- No APK is built. Android build CI compiles Kotlin/NDK sources only; device-level inference and performance tests remain outstanding.


## Source status correction (2026-12-06)

The earlier statements above that the Android bridge is text-only and that no image-input method exists are now stale. Current source has advanced:

- `GameMindJsBridge.analyzeLatestFrame(prompt, requestId)` reads the latest consented frame, bounds and decodes the JPEG, calls `InferenceEngine.sendImagePrompt(prompt, image)` under the same inference mutex as text generation, caps output, and zeroes the decoded image bytes in `finally`.
- `MainActivity` exposes the bridge after the text model is loaded and separately provides the mmproj selection/import flow.
- The JavaScript provider exposes the asynchronous vision callback with request timeout and disposal handling.
- The gameplay runtime now has optional multimodal perception. The settings checkbox is off by default; when enabled, the runtime runs OCR and local vision sequentially and verifies that the captured frame remains unchanged before planning. It retries once and fails closed if the frame changes or vision fails.
- Vision descriptions are supplementary context; they are not converted into absolute screen coordinates. As of 2026-12-08, the gameplay runtime permits only short `move_vector` and `camera_drag` gestures when a non-empty local vision description is present, within strict normalized bounds and after manual input arming plus calibration. This is an early experimental gate, not a semantic confidence check or proof that the described direction is correct. Combat actions remain disabled; `interact` remains limited to a clearly OCR-detected choice.
- The planner/runtime changes are covered by Node tests for frame consistency, missing vision provider rejection, the opt-in toggle, movement/camera bounds, and rejection of disabled combat actions.

This is source integration and CI compilation, not proof that a compatible mmproj can load or that image inference works reliably on the target phone. The exact text GGUF/mmproj pairing, native inference quality, latency, memory use, thermal behavior, and Arabic/game-icon understanding remain unverified on-device. Keep the vision checkbox off until the user has imported a matching projector and explicitly chooses to enable it. Do not use movement/camera automation until the visual output and calibration have been checked on the device. No APK has been built.
