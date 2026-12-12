# BetterGI-derived minimap algorithms

This directory records third-party provenance for two independently written Kotlin adaptations in:

- `android/app/src/main/java/ai/gamemind/genshin/vision/GenshinCameraOrientation.kt`
- `android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapTemplateMatcher.kt`

## Camera orientation estimator

The estimator adapts the radial-polar edge-pairing approach documented and implemented by BetterGI.

- Source: `BetterGenshinImpact/GameTask/Common/Map/Camera/CameraOrientationFromGia.cs`
- Repository: https://github.com/babalae/better-genshin-impact
- Upstream revision: see the source revision recorded in the corresponding Kotlin file.
- License: GNU General Public License version 3; see this directory's `LICENSE`.

Limitation: this estimates minimap camera view-sector rotation only. It does not verify player identity, world position, or character facing direction.

## Minimap template matcher

The matcher adapts BetterGI's coarse color matching, fine grayscale matching, masked squared-difference scoring, and map-coordinate conversion.

- Sources:
  - `BetterGenshinImpact/Core/Recognition/OpenCv/TemplateMatch/MiniMapMatchConfig.cs`
  - `BetterGenshinImpact/Core/Recognition/OpenCv/TemplateMatch/MatchContext.cs`
  - `BetterGenshinImpact/Core/Recognition/OpenCv/TemplateMatch/FastSqDiffMatcher.cs`
  - `BetterGenshinImpact/Core/Recognition/OpenCv/TemplateMatch/TemplateMatchNormalizer.cs`
  - `BetterGenshinImpact/GameTask/Common/Map/Maps/Base/BaseMapLayerByTemplateMatch.cs`
  - `BetterGenshinImpact/GameTask/Common/Map/Maps/Base/SceneBaseMapByTemplateMatch.cs`
- Repository: https://github.com/babalae/better-genshin-impact
- Upstream revision: `5d99958ea5c985605798c173b10802345aa5ee12`
- License: GNU General Public License version 3; see this directory's `LICENSE`.

The Kotlin implementation is an adaptation, not a verbatim copy. It returns an unverified map-position candidate only. It does not establish that the matched feature is the player marker and must not authorize autonomous movement.

These adaptations are distributed under GNU GPL version 3. Changes and adaptations are maintained in this repository.
