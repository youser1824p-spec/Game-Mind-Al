# Local Genshin minimap map assets

Game-Mind-Al can load map layers supplied by the device owner. No third-party
Genshin map tiles are bundled or downloaded by this loader.

## Directory layout

Place the following files together in an app-private directory:

- `manifest.json`
- One color image and one grayscale image for each layer.

Images may be PNG, WebP, JPG, or JPEG. File names must be simple names in the
same directory; subdirectories and path traversal are rejected.

## Manifest format

```json
{
  "schemaVersion": 1,
  "mapId": "my-map-pack",
  "layers": [
    {
      "layerId": "mondstadt-surface",
      "region": "Mondstadt",
      "floor": "surface",
      "scale": 1.0,
      "top": 0.0,
      "left": 0.0,
      "colorFile": "mondstadt-color.webp",
      "grayFile": "mondstadt-gray.webp"
    }
  ]
}
```

The color image must decode as 8-bit BGR and the grayscale image as 8-bit
single-channel data. Both images in a layer must have identical dimensions.
The coordinate metadata (`scale`, `top`, `left`) must come from the same
map coordinate system as the supplied images; placeholder values will produce
meaningless coordinates.


### Optional orientation-reference metadata (schema version 1)

A layer may include an optional orientationReference object. Older manifests without it remain valid. The object is provenance only and is always loaded with verified=false; a manifest cannot self-certify its own reference or enable movement.

```json
{
  "orientationReference": {
    "coordinateSpaceId": "source-map-coordinate-system-id",
    "vectorX": 0.0,
    "vectorY": -1.0,
    "referenceSource": "documented source or calibration record",
    "calibrationId": "independently assigned calibration identifier",
    "verificationMethod": "description of the independent verification protocol",
    "recordedAtUtc": "2026-01-01T00:00:00Z"
  }
}
```

vectorX and vectorY describe a unit direction vector in the layer's own coordinate space; they are not assumed to mean geographic north. The loader requires finite components with magnitude close to one and bounded, non-empty provenance identifiers. Values must come from a documented map source or separately supervised calibration; do not invent them. This metadata is retained on MapLayer for later review, but the current matcher and frame pipeline do not consume it to calculate heading. Player identity, camera-to-world alignment, and movement authorization remain unverified and unavailable.

## Current loader limits

- Manifest: at most 64 KiB.
- Layers: 1 to 12.
- Each image file: at most 128 MiB.
- Each image edge: 260 to 4096 pixels.
- Total pixels across loaded layers: at most 12 million.
- Images must be direct children of the selected map directory.

The loader owns the OpenCV Mats it returns. Call `LoadedMapAssets.close()`
when replacing or unloading a map pack.

## Integration status

The manifest parser and bounded image loader exist in
`GenshinMapAssetLoader.kt`. Android's document picker, copying selected files
into app-private storage, user-facing import controls, and connection to the
screen-capture/minimap pipeline are not wired yet.

A successful image load still produces only map layers for candidate matching.
It does not verify the player's marker or world heading and must not unlock
movement by itself.
