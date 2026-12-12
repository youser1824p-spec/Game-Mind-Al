# Genshin heading-source audit

This note records the current boundary between minimap camera evidence, map-relative rotation, and character-facing evidence. It prevents a camera estimate from being silently promoted into a player heading.

## Findings in the current Android implementation

- `GenshinCameraOrientation.estimate` analyzes the radial view-sector pattern in the minimap crop. Its own contract says that it estimates camera rotation only; it does not identify the player marker or world heading.
- `GenshinMinimapFramePipeline` retains three camera-orientation samples only when map identity and capture generation agree and timestamps are fresh. The JSON deliberately marks camera rotation, facing direction, player identity, and movement authorization as unavailable/false.
- `GenshinMinimapFeatureMatcher` estimates an affine transform from minimap image coordinates into a supplied reference map layer. Its `rotationDegrees` is relative to that layer; the matcher explicitly does not establish geographic north.
- The current map manifest carries map identity and per-layer `scale`, `top`, and `left`. It has no north-axis reference or attested orientation metadata.
- The Android source tree has no independent game-camera or player-heading sensor source. Device orientation sensors, even if added, would describe the phone rather than the in-game camera and cannot substitute for game-frame evidence.

## Reuse decision

Keep the existing Android/OpenCV minimap camera estimator and SIFT/RANSAC map matcher. Do not import a desktop navigation stack wholesale: the public AGI research fork describes a substantially heavier segmentation, depth-estimation, and local-planning pipeline, which is not a suitable drop-in for this phone-only build.

The BetterGI path-following code is a useful reference for the distinction between camera orientation and character orientation, but its desktop input/capture layer is not directly portable. Any algorithm reuse must retain its upstream license and attribution requirements.

## What is still required before a world-relative heading can be calculated

1. A map-layer north-axis reference with explicit provenance. The current `scale/top/left` metadata is insufficient.
2. A documented and independently calibrated sign/zero convention linking the minimap camera-sector angle to the map-matcher affine rotation. Do not add or subtract the two angles until this convention is established.
3. A separate decision about whether the control task needs camera heading or character facing. They are not interchangeable when the camera can orbit independently.
4. A controlled, user-supervised on-device calibration after an APK is approved. Compare the predicted map-relative direction with visible map landmarks and known manual movement; disagreement must invalidate the candidate.

## Safety boundary

Any future intermediate result must be named as a candidate and carry its source frame time, capture generation, map identity, coordinate space, and calibration provenance. Until all independent checks are implemented and validated, it must keep:

- `verified: false`
- `worldHeadingAvailable: false`
- `playerIdentityVerified: false`
- `canGuideMovement: false`

This does not change the existing movement, climbing, stamina, edge, or combat gates. No tests, CI jobs, or APK builds are implied by this audit.
