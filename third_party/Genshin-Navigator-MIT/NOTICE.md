# Genshin Navigator algorithm attribution

This project includes an independently written Kotlin adaptation of the SIFT
feature matching and affine-RANSAC localization approach described in:

- Project: Genshin Navigator
- Source file: `src/genshin_navigator/matcher.py`
- Repository: https://github.com/MaxWay12/Genshin-Navigator
- License: MIT
- Upstream license copyright: Copyright (c) 2026 MaxWay12

Adapted file in this repository:

- `android/app/src/main/java/ai/gamemind/genshin/vision/GenshinMinimapFeatureMatcher.kt`

The adaptation uses OpenCV's SIFT descriptors, Lowe ratio filtering,
`estimateAffinePartial2D` with RANSAC, and the transformed minimap center to
produce an unverified map-position candidate. It is not a verbatim copy.

The upstream project's README explicitly excludes HoYoverse map tiles, POI
content, point images, artwork, and other game assets from its MIT license.
No such assets are copied or included by this attribution or adaptation.
Users must provide map packs they are entitled to use.

## MIT License

Copyright (c) 2026 MaxWay12

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
