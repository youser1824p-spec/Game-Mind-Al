plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.jetbrains.kotlin.android)
}

val withSherpaRuntime = providers.gradleProperty("withSherpaRuntime").orNull == "true"

val prepareWebAssets by tasks.registering(org.gradle.api.tasks.Copy::class) {
    from(rootProject.projectDir.parentFile) {
        include("index.html")
        include("core/**")
    }
    into(layout.buildDirectory.dir("generated/webAssets"))
}

android {
    namespace = "ai.gamemind"
    compileSdk = 36

    defaultConfig {
        applicationId = "ai.gamemind.app"
        minSdk = 33
        targetSdk = 36
        versionCode = 2
        versionName = "0.1.1"

        // This project currently targets the user's ARM64 Android phone.
        ndk {
            abiFilters += "arm64-v8a"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlin {
        jvmToolchain(17)
    }

    if (withSherpaRuntime) {
        sourceSets.getByName("main").java.srcDir("src/sherpa/java")
    }

    sourceSets.getByName("main").assets.setSrcDirs(
        listOf(layout.buildDirectory.dir("generated/webAssets"))
    )
}

tasks.named("preBuild").configure {
    dependsOn(prepareWebAssets)
}

dependencies {
    implementation(project(":llamaRuntime"))
    implementation(libs.androidx.activity)
    implementation(libs.androidx.core.ktx)
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
    // Bundled Latin-script OCR; Arabic ONNX files are metadata-checked before backend integration.
    implementation("com.google.mlkit:text-recognition:16.0.1")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.21.1")
    // PaddleOCR Android SDK preprocessing and DB post-processing.
    implementation("com.quickbirdstudios:opencv:4.5.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // Local Arabic phonemization for Sherpa Kokoro/Nabra TTS; native Android AAR includes eSpeak data.
    implementation("com.github.csukuangfj.piper-phonemize:piper-phonemize:v1.6.1")
    if (withSherpaRuntime) {
        implementation(files("libs/sherpa-onnx-v2.0.3-arm64-static.aar"))
    }
}

/*
 * The pinned llama.cpp Android submodule contains two prompt-position accounting
 * mistakes. Keep this narrow source patch in the parent project and apply it
 * before any llamaRuntime CMake configuration/build task.
 */
val applyLlamaContextAccountingFix by tasks.registering {
    doLast {
        val nativeSource = rootProject.projectDir.parentFile.resolve(
            "llama.cpp/examples/llama.android/lib/src/main/cpp/ai_chat.cpp"
        )
        check(nativeSource.isFile) {
            "Pinned llama.cpp source is missing: ${nativeSource.absolutePath}"
        }

        var source = nativeSource.readText()

        // Fix prompt-size accounting and generation stop position.
        val oldDeclaration = "const int user_prompt_size = (int) user_tokens.size();"
        val oldResize = "user_tokens.resize(max_batch_size);"
        val oldStop = "stop_generation_position = current_position + user_prompt_size + n_predict;"
        if (oldDeclaration in source) {
            check(
                source.windowed(oldDeclaration.length).count { it == oldDeclaration } == 1 &&
                source.windowed(oldResize.length).count { it == oldResize } == 1 &&
                source.windowed(oldStop.length).count { it == oldStop } == 1
            ) {
                "llama.cpp prompt-accounting source differs; refusing unsafe patch."
            }
            source = source.replace(
                oldDeclaration,
                "int user_prompt_size = static_cast<int>(user_tokens.size());"
            )
            source = source.replace(
                oldResize,
                oldResize + "\n        user_prompt_size = static_cast<int>(user_tokens.size());"
            )
            source = source.replace(
                oldStop,
                "stop_generation_position = current_position + n_predict;"
            )
        } else {
            check(
                "int user_prompt_size = static_cast<int>(user_tokens.size());" in source &&
                "stop_generation_position = current_position + n_predict;" in source
            ) {
                "llama.cpp prompt-accounting patch is missing or source has changed."
            }
        }

        // Keep the batch cursor synchronized with the global KV-cache position.
        val functionStart = source.indexOf("static int decode_tokens_in_batches(")
        val functionEndMarker = "\nextern \"C\"\nJNIEXPORT jint JNICALL\nJava_com_arm_aichat_internal_InferenceEngineImpl_processSystemPrompt"
        val functionEnd = source.indexOf(functionEndMarker, functionStart)
        check(functionStart >= 0 && functionEnd > functionStart) {
            "Could not locate the pinned llama.cpp batch decoder."
        }
        val currentFunction = source.substring(functionStart, functionEnd)
        val patchedFunction = """static int decode_tokens_in_batches(
        llama_context *context,
        common_batch &batch,
        const llama_tokens &tokens,
        const llama_pos start_pos,
        const bool compute_last_logit = false) {
    llama_pos position = start_pos;
    LOGd("%s: Decode %d tokens starting at position %d", __func__, (int) tokens.size(), start_pos);

    for (int i = 0; i < (int) tokens.size(); i += BATCH_SIZE) {
        const int cur_batch_size = std::min((int) tokens.size() - i, BATCH_SIZE);

        if (position + cur_batch_size > DEFAULT_CONTEXT_SIZE - OVERFLOW_HEADROOM) {
            LOGw("%s: Current batch won't fit into context! Shifting...", __func__);
            current_position = position;
            shift_context();
            position = current_position;
            if (position + cur_batch_size > DEFAULT_CONTEXT_SIZE - OVERFLOW_HEADROOM) {
                LOGe("%s: Batch still cannot fit after context shift.", __func__);
                return 1;
            }
        }

        batch.clear();
        LOGv("%s: Preparing a batch size of %d starting at: %d", __func__, cur_batch_size, i);
        for (int j = 0; j < cur_batch_size; j++) {
            const llama_token token_id = tokens[i + j];
            const llama_pos token_position = position + j;
            const bool want_logit = compute_last_logit && (i + j == tokens.size() - 1);
            batch.add(token_id, token_position, 0, want_logit);
        }

        const int decode_result = llama_process(context, LLAMA_PROCESS_TYPE_DECODE, batch.get());
        if (decode_result) {
            LOGe("%s: llama_decode failed w/ %d", __func__, decode_result);
            return 1;
        }

        position += cur_batch_size;
        current_position = position;
    }
    return 0;
}"""
        if (currentFunction != patchedFunction) {
            val expectedOldSignature = "const llama_pos start_pos,"
            check(expectedOldSignature in currentFunction) {
                "llama.cpp batch decoder differs from the expected pinned source."
            }
            source = source.replace(currentFunction, patchedFunction)
        }

        // The batch decoder now advances current_position itself.
        val oldPositionAdvance = "    current_position += user_prompt_size;\n"
        if (oldPositionAdvance in source) {
            source = source.replace(
                oldPositionAdvance,
                "    // decode_tokens_in_batches keeps current_position synchronized.\n"
            )
        } else {
            check("// decode_tokens_in_batches keeps current_position synchronized." in source) {
                "llama.cpp user-prompt position update differs from expected source."
            }
        }

        check(source.contains("current_position = position;"))
        check(source.contains("stop_generation_position = current_position + n_predict;"))
        nativeSource.writeText(source)
    }
}

rootProject.allprojects {
    tasks.configureEach {
        if (name.startsWith("configureCMake") || name.startsWith("externalNativeBuild")) {
            dependsOn(applyLlamaContextAccountingFix)
        }
    }
}
