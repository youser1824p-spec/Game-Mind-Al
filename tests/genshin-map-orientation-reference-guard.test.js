'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

const loader = read('android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMapAssetLoader.kt');
const templateMatcher = read('android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapTemplateMatcher.kt');
const featureMatcher = read('android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapFeatureMatcher.kt');
const pipeline = read('android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapFramePipeline.kt');
const preprocessor = read('android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapFramePreprocessor.kt');

test('map packs may omit orientation metadata without breaking legacy layer loading', () => {
  assert.match(loader, /if\s*\(!entry\.has\("orientationReference"\)\s*\|\|\s*entry\.isNull\("orientationReference"\)\)\s*return null/);
  assert.match(loader, /orientationReference\s*=\s*orientationReference/);
  assert.match(templateMatcher, /orientationReference:\s*OrientationReference\?\s*=\s*null/);
});

test('orientation metadata is validated as finite unit-vector provenance before image decoding', () => {
  const parseCall = loader.indexOf('val orientationReference = parseOrientationReference(entry, layerId)');
  const imageResolve = loader.indexOf('val colorFile = resolveImage(');
  const parser = loader.indexOf('private fun parseOrientationReference(');
  assert.ok(parseCall >= 0 && imageResolve > parseCall && parser > parseCall);
  assert.ok(loader.includes('!vectorX.isFinite() || !vectorY.isFinite()'));
  assert.ok(loader.includes('magnitude !in 0.95..1.05'));
  assert.ok(loader.includes('coordinateSpaceId.isEmpty()'));
  assert.ok(loader.includes('referenceSource.isEmpty()'));
  assert.ok(loader.includes('calibrationId.isEmpty()'));
  assert.ok(loader.includes('verificationMethod.isEmpty()'));
  assert.ok(loader.includes('verified = false'));
});

test('orientation provenance is carried into the exact matched reference layer', () => {
  assert.match(featureMatcher, /val orientationReference:\s*ReferenceLayerOrientation\?\s*=\s*null/);
  assert.ok(pipeline.includes('orientationReference = layer.orientationReference?.let'));
  assert.ok(pipeline.includes('ReferenceLayerOrientation('));
  assert.ok(pipeline.includes('orientationReference = referenceLayers.firstOrNull { it.layerId == consensus.layerId }?.orientationReference'));
});

test('frame diagnostics expose provenance but never certify north, player facing, or movement', () => {
  assert.ok(pipeline.includes('put("verified", false)'));
  assert.ok(pipeline.includes('put("usableForNorthAlignment", false)'));
  assert.ok(pipeline.includes('put("canGuideMovement", false)'));
  assert.ok(pipeline.includes('put("facingDirectionAvailable", false)'));
  assert.ok(pipeline.includes('put("playerIdentityVerified", false)'));
  assert.ok(pipeline.includes('Candidate.canGuideMovement remain false by construction'));
});

test('unverified orientation metadata is not used to rotate the minimap or authorize input', () => {
  assert.ok(pipeline.includes('rotationDegrees = 0.0'));
  assert.ok(preprocessor.includes('supplied rotation must come from an independently validated north-alignment'));
  assert.ok(preprocessor.includes('This class does not identify the player or authorize movement'));
});
