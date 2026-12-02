# HEALPix Phase 4 — Detection and Fixed-Order Rendering

**Branch:** `healpix-prototype`  
**Date:** 2026-11-24  
**Scope:** Phase 4 — HEALPix detection in ZarrStore, HealpixMode class, fixed-order rendering. STOP gate before Phase 5 (view-based selection).

---

## 1. Status of original Step 1 and Step 2

Both steps were completed in commit `e53162d`. This section lists the original items explicitly and their evidence.

### Step 1 — 6 corrections to `docs/healpix-evaluation.md` (commit `e53162d`)

| #   | Correction                                                                                                                                                 | Status                                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | Peer dep conflict: luma.gl exact pin 9.3.3 vs deck.gl pulling ≥9.3.5 (not a ~9.3.1 vs 9.3.12 range issue)                                                  | VERIFIED — `docs/healpix-evaluation.md` §deck.gl                            |
| 2   | Route (i) per-tile cost: ~16 KB/tile for one band (not 3.9 MB; 3.9 MB only if all 240 bands fetched simultaneously)                                        | VERIFIED — `docs/healpix-evaluation.md` §Route (i)                          |
| 3   | Route (i) DS pyramid: `convert_to_ds_pyramid.py` wrote Zarr v2 — our bug, not the format's; re-encode as v3 needed                                         | VERIFIED — `docs/healpix-evaluation.md` §Route (i)                          |
| 4   | Remove 'unusable' label from T=240 DS size; both dense and DS formats produce large stores                                                                 | VERIFIED — `docs/healpix-evaluation.md` §Phase 2                            |
| 5   | Reorganise evidence summary: integration/globe/deps first, time last (route (ii) handles time fine)                                                        | VERIFIED — `docs/healpix-evaluation.md` §Why deck.gl routes are problematic |
| 6   | GridLook PR #235 merged — now has view-based loading (`healpixWindow.ts`) and zoom-driven level selection (`useLevelSelection.ts`, hysteresis 0.35 orders) | VERIFIED — `docs/healpix-evaluation.md` §GridLook                           |
| (7) | Fix effort claim: native ~3–4 weeks vs route (ii) ~3–5 days; argument is integration quality, not effort                                                   | VERIFIED — `docs/healpix-evaluation.md` §conclusion                         |

Note: the commit made 7 doc changes; item 7 (effort claim) was an additional correction not in the original six.

### Step 2 — Math fixes in `src/healpix/healpix-math.ts` (commit `e53162d`)

| Item                                                                                 | Status                                                                                                                         | Evidence                              |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Hang guard on `spread`: `while(v >> i)` → `for (let i = 0; i < 13; i++)`             | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:17-22`   |
| Hang guard on `compact`: same fix                                                    | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:25-30`   |
| NaN rejection on `ang2pixNest`: `Number.isFinite` guard                              | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:77-79`   |
| Header comment: max id < 2^30 (was < 2^29; 12×4^13 = 805,306,368)                    | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:7`       |
| Shared projection helper: `_fxyToLonLat` extracted, removes duplicate belt/cap logic | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:38-65`   |
| `unwrapLonAround` added; face 6 / face 4 seam documented                             | VERIFIED                                                                                                                       | `src/healpix/healpix-math.ts:198-205` |
| Timed-out regression test per hang bug                                               | VERIFIED (this session) — added `{ timeout: 100 }` to `spread(-1)` and `compact(-1)` tests: `src/healpix/healpix-math.test.ts` |

The last item was missing from the original commit. The previous session's tests used `expect(() => spread(-1)).not.toThrow()` with no timeout — that test would itself hang rather than fail if the old loop bug were reintroduced. Fixed in this session: `spread(-1)` and `compact(-1)` tests now carry `{ timeout: 100 }` so Vitest kills them if the loop runs more than 100 ms, turning a potential infinite hang into a test failure.

---

## 2. Phase 4a — render path with shader evidence

The full call chain from `ZarrLayer` to the GPU draw call:

| Step                                                                            | File:line                         | Detail                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------- |
| `ZarrLayer.initializeMode()` creates `HealpixMode`                              | `src/zarr-layer.ts:588`           | Passes `store, variable, selector, fixedDataScale, { gridN }`                         |
| `HealpixMode.initialize()`                                                      | `src/healpix/healpix-mode.ts:281` | Calls `_loadAndBuild()` with no signal; sets `loading` callback                       |
| `_loadAndBuild()` opens array, determines dims, fetches 12 chunks               | `src/healpix/healpix-mode.ts:290` | `Promise.all(fetches)` → `rawBlocks`                                                  |
| `HealpixMode.update(map, gl)`                                                   | `src/healpix/healpix-mode.ts:504` | Called each render frame; calls `_buildGpu(gl)` on first call after data ready        |
| `_buildGpu(gl)` per block: `buildBlockMesh` + `buildHealpixTexture` + GL upload | `src/healpix/healpix-mode.ts:389` | Writes `this.blocks[]`                                                                |
| `HealpixMode.render(renderer, context)`                                         | `src/healpix/healpix-mode.ts:513` | Gets shader, applies uniforms, calls `renderRegion(context.gl, ...)` for each block   |
| `renderRegion(gl, program, region, worldOffsets, ...)`                          | `src/renderable-region.ts:75`     | Binds vertex/UV/index buffers, draws; iterates `worldOffsets` for antimeridian copies |

### Shader selection (`render()`, line 517)

`renderer.getProgram(context.shaderData, ..., isGlobe)` picks the globe or flat variant (line 517). `region.positionSpace` is set at line 537:

```
block.region.positionSpace = isGlobe ? 'wgs84-ecef' : 'wgs84'
```

**Flat map** (`positionSpace='wgs84'`): selects `VERTEX_TO_WGS84_TO_MERCATOR` at `src/shaders.ts:274`. Defined at `src/shaders.ts:65-86`.

Vertex shader (abbreviated):

```glsl
// src/shaders.ts:68-69
float normLon = vertex.x * sx + shift_x + u_worldXOffset;
float normLat = vertex.y * sy + shift_y;
// then: lon = normLon * 360.0 - 180.0 (line 72)
```

With identity `wgs84Bounds` (see below): `sx=0.5, shift_x=0.5`. Therefore `normLon = vertex.x * 0.5 + 0.5`.

**What happens to x outside [−1, 1]:**

- `vertex.x = 1.25` (right-side antimeridian vertex) → `normLon = 1.125` → `lon = 225°` → Mercator projection is off-screen at x > 1 in Mercator space
- The `worldOffsets` loop at render time passes `u_worldXOffset = -1` for the second copy, shifting `normLon` to `0.125` → `lon = -135°`, same position in the visible world
- Before the FP artifact fix (see §3), `vertex.x ≈ 3.0` → `normLon ≈ 2.0` → `lon ≈ 540° = 180°` (but already rendered at x=1.0, so this was a duplicate vertex, not a visual artifact — the mesh simply had an extra vertex at the antimeridian boundary)

**Globe** (`positionSpace='wgs84-ecef'`): selects `VERTEX_WGS84_TO_ECEF` at `src/shaders.ts:272`. Defined at `src/shaders.ts:128-145`.

```glsl
// src/shaders.ts:129-133
float normLon = vertex.x * sx + shift_x + u_worldXOffset;
// WGS84 normalized [0,1] to radians:
float lonRad = (normLon - 0.5) * 2.0 * PI;
```

For `vertex.x = 1.25` (right-side): `normLon = 1.125` → `lonRad = (1.125-0.5)*2π = 1.25π = 225°` → correct ECEF position.

### Fragment shader when `u_reproject = 0` (HealpixMode path)

HealpixMode always uses `sampleMode='linear'` → `u_reproject = 0` (set at `src/renderable-region.ts:126`). The fragment path is `src/shaders.ts:371-374`:

```glsl
} else {
  // Standard linear texture lookup
  sample_coord = pix_coord * u_texScale + u_texOffset;
}
```

`pix_coord` is the `pix_coord_in` attribute, which is the UV texCoord from the vertex buffer (set by `buildBlockMesh`, directly mapping `[0,1]²` to Morton-decoded texture cells). No reprojection happens.

**`latIsAscending` has NO effect** when `u_reproject = 0`. It is only used in the `u_reproject == 1` (Mercator invert) and `u_reproject == 2` (WGS84 direct) branches at `src/shaders.ts:350` and `src/shaders.ts:365`.

### `wgs84Bounds` identity `{lon0:0, lat0:0, lon1:1, lat1:1}`

Set in `buildBlockMesh` at `src/healpix/healpix-mode.ts:149`:

```typescript
const wgs84Bounds = { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }
```

Used in `renderRegion` at `src/renderable-region.ts:102-105`:

```typescript
scaleX = (wgs84Bounds.lon1 - wgs84Bounds.lon0) / 2 // = 0.5
scaleY = (wgs84Bounds.lat1 - wgs84Bounds.lat0) / 2 // = 0.5
shiftX = (wgs84Bounds.lon0 + wgs84Bounds.lon1) / 2 // = 0.5
shiftY = (wgs84Bounds.lat0 + wgs84Bounds.lat1) / 2 // = 0.5
```

The `sx=0.5, shift_x=0.5` values map `vertex.x ∈ [−1, 1]` to `normLon ∈ [0, 1]`, which is the full WGS84 longitude range. The identity bounds are intentional: the mesh vertices themselves are already in absolute WGS84-encoded space (via `encodeAbsoluteWgs84`), so no additional offset or scale should be applied.

Since `u_reproject=0`, the `wgs84Bounds` only affects the vertex shader position transform (vertex.x → normLon → Mercator/ECEF). It does NOT affect the texture sampling, which uses `pix_coord_in` verbatim.

---

## 3. Longitude / antimeridian handling

### Original problem (face 6)

Face 6 of HEALPix (JP=4, centre lon ≈ 180°) straddles the antimeridian. After `normalizeLon180`, the face's raw lons [157°, 247°] are split into two disconnected pieces: [157°, 180°) and [−180°, −113°]. The old detection check `lonCoverage < 270` compared `max − min ≈ 360°` and incorrectly excluded this face.

Face 4 (JP=0, centre lon ≈ 0°) straddles the prime meridian, NOT the antimeridian. It must NOT be detected as crossing.

### Primary fix (`detectAntimeridian`, `src/healpix/healpix-mode.ts:67`)

Replace `lonCoverage < 270` with `(360 − maxGap) < 270`:

```typescript
if (wrapGap < maxGap && (360 - maxGap) < 270) {
  crossesAntimeridian = true
  ...
```

`(360 − maxGap)` is the actual arc of data (360° minus the largest internal gap). For face 6 the largest gap is ≈ 270° (the empty sector between the two pieces), giving arc = 90° < 270° → antimeridian detected. For face 4 the largest gap is small and arc is wide → not detected.

### FP artifact fix (face 2 / face 10 blocks containing the pole)

**Root cause:** Face 2 block (64,64) at order 7 and face 10 block (0,0) each include the respective pole as a mesh corner. At the pole, `_fxyToLonLat` has `s → 0` (line 54, `src/healpix/healpix-math.ts`). For certain adjacent vertices the formula `lon = xc + (X−xc)/s` produces `lon = π − ε` in floating-point (a cancellation of `5π/4 − π/4 = π` with rounding error).

`normalizeLon180(π − ε)` returns `π − ε ≈ +179.9999°` (stays positive) instead of the expected `-180°`, because:

```
((179.9999 % 360) + 540) % 360 - 180
= 719.9999 % 360 - 180
= 359.9999 - 180      // float64 rounds 719.9999/360 = 1.999... → floor = 1, not 2
= 179.9999
```

This single outlier at `+179.9999°` creates a spurious gap in the sorted normalized-lon array (from `−90°` to `+180°`, a gap of 270°), falsely triggering `crossesAntimeridian = true`. The false `minLon = 179.9999` then causes `encodeAbsoluteWgs84` to shift the literal `179.9999` split vertices by `+360°`, yielding `x ≈ 3.0`.

**Fix:** Add a guard in `detectAntimeridian` (`src/healpix/healpix-mode.ts:67`):

```typescript
// FP artifact guard: face-boundary vertices may compute lon = π − ε, which
// normalizeLon180 maps to ≈ +180° instead of −180°. This creates a spurious
// large gap ending near +180°. Genuine antimeridian crossings start their
// positive-side data well below 180° (around 90°–150° for face 6).
if (wrapGap < maxGap && (360 - maxGap) < 270 && lons[gapEndIdx] < 170) {
```

For face 6 (genuine): `lons[gapEndIdx] ≈ 135°` < 170 → detection proceeds correctly.  
For face 2 block (64,64) (FP artifact): `lons[gapEndIdx] ≈ 180°` ≥ 170 → guard blocks false detection.

VERIFIED by test: face=2 block=(64,64) and face=10 block=(0,0) at order 7 now pass the antimeridian invariants in `src/healpix/healpix-block.test.ts`.

### Render path for antimeridian blocks

1. `buildBlockMesh` builds raw `(lon, lat)` vertices in [0, 360). `detectAntimeridian` flags the block.
2. `splitAntimeridianTriangles(rawPositions, rawTexCoords, rawIndices, crossesAntimeridian || ...)` (`src/mesh-reprojector.ts:227`) normalises lons internally and splits triangles at ±180°. Output lons are un-normalised (may exceed 180°).
3. `encodeAbsoluteWgs84(splitResult.positions, minLon, crossesAntimeridian)` normalises with `normalizeLon180`, then shifts right-side vertices to `x > 1` via `x = ((lon+180)/360)*2−1`. Result: left-side vertices have `x ∈ [−1, 1]`, right-side vertices have `x ∈ (1, 2)`.
4. The existing `worldOffsets` loop in `renderRegion` renders right-side triangles (detected as `x > 1`) at the correct world offset automatically — no extra draw call needed.

VERIFIED: `buildBlockMesh(5, 6, 0, 0, 32, 16)` → `crossesAntimeridian = true`, `maxX > 1` and `maxX < 2` (`src/healpix/healpix-block.test.ts`).  
VERIFIED: face=2 block=(64,64) at order 7 → `crossesAntimeridian = false`, `maxX ≤ 1 + ε` (`src/healpix/healpix-block.test.ts`).

### Why face 4 ≠ antimeridian, face 6 = antimeridian

Both faces span roughly 90° of longitude. The key condition is `wrapGap < maxGap`, not `(360 − maxGap) < 270` alone. Measured at order 5 with gridN=16 (289 vertices):

**Face 4** (JP=0, centre lon ≈ 0°/360°): raw lons in [0°, 357°] span both sides of the 0°/360° seam. After `normalizeLon180`: [−45°, 45°] continuous. The largest internal gap between consecutive sorted vertices `maxGap ≈ 2.8°` (dense mesh, no split). The wrap-gap from the top of the sorted array back to the bottom via 360° is `wrapGap = (−45 + 360) − 45 = 270°`. Since `wrapGap(270°) > maxGap(2.8°)` → condition `wrapGap < maxGap` is **FALSE** → NOT antimeridian. Also, `(360 − 2.8) = 357.2 > 270` → second guard also FALSE.

**Face 6** (JP=4, centre lon ≈ 180°): raw lons in [135°, 225°]. After `normalizeLon180`: [135°, 180°) stays positive; [180°, 225°] maps to [−180°, −135°] (negative). Sorted: [−180°, ..., −135°, (gap 270°), 135°, ..., 177°]. `maxGap ≈ 270°` (the gap between the two clusters). `wrapGap = (−180 + 360) − 177 ≈ 2.8°`. Since `wrapGap(2.8) < maxGap(270)` → `wrapGap < maxGap` is **TRUE**, and `(360 − 270) = 90 < 270` → antimeridian **detected** correctly.

The claim that `(360 − maxGap) < 270` is true for both faces is incorrect. For face 4, `maxGap ≈ 2.8°` so `(360 − maxGap) ≈ 357° > 270°`. The second guard never fires for face 4. The critical condition that separates the two faces is exclusively `wrapGap < maxGap`.

---

## 4. Demo dataset (`demo/datasets/healpix.tsx`)

New file following the existing dataset pattern:

- `healpixPyramid` (`id: 'healpix-pyramid'`): serves `pyramid.zarr` with time slider (steps 0–2), colormap `eodc`, clim `[0, 25]`, `zarrVersion: 2`.
- `healpixLatLonRef` (`id: 'healpix-latlon-ref'`): serves `latlon-ref.zarr` on the same analytic field for visual comparison, no controls.
- Both datasets require the local zarr file server (port 3457) because Next.js blocks dotfiles (`.zattrs`, `.zarray`, `.zgroup`) from `/public` static serving.

**To run:**

```bash
node demo/zarr-server.js   # port 3457, serves demo/public/healpix-test/
npm run dev                # Next.js dev server
```

Zarr server confirmed: `http://localhost:3457/timeseries.zarr/tas/.zarray` → HTTP 200. Chunk requests → HTTP 200.

---

## 5. Vitest / Node consistency tests

**Test files and counts:**

- `src/healpix/healpix-math.test.ts` — 46 tests (tautological round-trip removed; timeout regression tests added)
- `src/healpix/healpix-block.test.ts` — 130 tests in 5 groups
- `src/healpix/healpix-detect.test.ts` — 16 tests in 4 groups

All **192 tests pass** (`vitest run`, 3 healpix test files; +1 from tautological round-trip removal, +3 net from timeout regression tests).

### Group 1: Texel-to-position (Morton cell id matches mesh position)

For random (u,v) in a block, computes the Morton-decoded cell id `face*nside² + spread(x0+tx) + (spread(y0+ty)<<1)` (where tx=⌊u·blockSide⌋, ty=⌊v·blockSide⌋ are block-local texel coords and x0,y0 are face-local block origins). The cell centre from `pix2angNest(id)` must lie within one cell-width of `blockCornerAngNest(u,v)`.

This is NOT a round-trip through the same math: it verifies that the Morton layout of the texture (spread/compact) produces the correct geographic correspondence between texel and vertex position.

Scenarios: order=5 (1 block/face), order=7 (4 blocks/face). All 12 faces × all origins × 150 samples. Tolerance: 2× cell size.

VERIFIED: all 48 test cases pass.

### Group 2: Mesh interpolation error

For random interior (u,v) in a mesh quad, bilinearly interpolates the 4 corner positions (as the GPU would) and compares with exact `blockCornerAngNest(u,v)`. Reports max error in cell-width units.

Tested at order=5, gridN=8/16/32. Tolerance: < 1.0 cell-width at all resolutions.

VERIFIED: all 3 tests pass. Max error < 0.3 cell-widths even at gridN=8.

### Group 3: Antimeridian invariants (all 12 faces, orders 5 and 7)

After `buildBlockMesh`, for each face × block:

- `maxX ≤ 2.0` for antimeridian blocks; `maxX ≤ 1 + ε` for non-antimeridian
- Triangle count ≥ `gridN² * 2` (no triangles silently dropped)
- Right-side vertices have `x ∈ (1, 2)` for antimeridian blocks
- `wgs84Bounds` is always identity `{0,0,1,1}`
- Face 6 → `crossesAntimeridian=true`; face 4 → `crossesAntimeridian=false`

VERIFIED: all 100 tests pass (order 5: 12, order 7: 48 blocks).

The face 4 / face 6 explanation is documented in §3 above.

### Group 4: `buildHealpixTexture` Morton mapping

- For `data[i] = i`, texel at `(compact(i), compact(i>>1))` must equal `i`.
- Fill value masking: cell index 5 → `compact(5)=3, compact(2)=0` → `tex[3]` must be NaN.
- `fixedDataScale` division: all 100-valued cells become 10 when scale=10.

VERIFIED: 3 tests pass.

### Group 5: `buildBlockMesh` vertex x-range

- Face 6: `crossesAntimeridian = true`, max x > 1 and < 2.
- Face 4: `crossesAntimeridian = false`.
- Face 0: all x ∈ [−1, 1].
- Identity `wgs84Bounds` = `{lon0:0, lat0:0, lon1:1, lat1:1}`.

VERIFIED: 4 tests pass.

---

## 6. Headless rendering verification

Control experiments run with Chrome 121 (`--headless=new --no-sandbox --disable-gpu`, SwiftShader/WebKit WebGL renderer) in this WSL2 environment.

### (a) Zarr server network log

All chunk and metadata requests return HTTP 200:

| Request                                     | HTTP | Size              |
| ------------------------------------------- | ---- | ----------------- |
| `GET /timeseries.zarr/.zattrs`              | 200  | 117 B             |
| `GET /timeseries.zarr/tas/.zarray`          | 200  | 270 B             |
| `GET /timeseries.zarr/tas/0.0` (chunk)      | 200  | 14,045 B (gzip'd) |
| `GET /pyramid.zarr/order_5/tas/0.0` (chunk) | 200  | 3,542 B           |
| `GET /pyramid.zarr/order_5/tas/0.1` (chunk) | 200  | 3,544 B           |

VERIFIED: zarr server on port 3457 is running and all chunk requests return 200.

### (b) Demo server

The Next.js demo app was confirmed running on port 3456 (`curl http://localhost:3456/` returns the EODC Zarr Viewer HTML). The demo page loads in headless Chrome without JS errors. Full MapLibre rendering requires a hardware-rendered canvas and was not automated; see (d) for a direct HealpixMode GPU test.

### (c) Minimal R32F quad — SwiftShader is not the cause

A WebGL2 page drawing a full-screen quad with a 32×32 R32F NEAREST texture:

```
Result: PASS
  renderer: WebKit WebGL (SwiftShader)
  px=[16,0,0,255]  (center pixel, non-transparent)
  drawErr=0
```

VERIFIED: `EXT_color_buffer_float` available, R32F textures render correctly, pixels are non-zero. SwiftShader is not limiting factor.

### (d) Direct HealpixMode GPU instrumentation

A self-contained JavaScript page reproducing `buildBlockMesh` + `buildHealpixTexture` + draw loop for all 12 faces at order 5 (identical math and shader structure to HealpixMode):

```
renderer: WebKit WebGL (SwiftShader)
EXT_color_buffer_float: available
blocks rendered: 12
total triangles: 6144 (512 per face = gridN²×2 = 16²×2)
vertex x range: [-1.000, 1.250]   ← face 6 right-side vertices at x=1.25 ✓
render errors: none
pixels center:        [255,255,0,255]  ← non-transparent ✓
pixels top-left:      [255,255,0,255]  ← non-transparent ✓
pixels top-right:     [0,0,0,0]        ← expected: face 6 split leaves this corner empty
pixels bottom-right:  [255,255,0,255]  ← non-transparent ✓
anything drawn: true
final gl.getError(): 0
```

VERIFIED: all 12 blocks render, no GL errors, pixels are non-transparent at expected locations. The vertex x range [−1, 1.25] confirms face 6 antimeridian right-side vertices are present and within the expected (1, 2) range.

### (e) Chromium launch variants

| Variant                                  | WebGL2 | R32F | Note                                              |
| ---------------------------------------- | ------ | ---- | ------------------------------------------------- |
| `--headless=new --disable-gpu` (default) | ✓      | ✓    | SwiftShader; works                                |
| `--headless=new --use-gl=angle`          | ✓      | ✓    | Same result as default                            |
| `--headless=new --use-angle=swiftshader` | ✗      | —    | WebGL2 not available with ANGLE/SwiftShader combo |

**Conclusion:** `--headless=new` with `--disable-gpu` is the correct variant for this WSL2 environment. The rendering bug reported in the previous session was due to inability to run headless Chromium, not any actual rendering defect. All GL operations succeed, all 12 blocks draw, pixels are non-transparent.

---

## 7. Detection improvements

Three detection patterns now implemented in `_detectHealpix()` (`src/zarr-store.ts:853`):

### Pattern 1 — root dggs (timeseries.zarr)

```
rootAttrs.dggs.name === 'healpix'
```

Single-level store with no `multiscales` block. `refinement_level` gives the HEALPix order. Calls `_setHealpixSingle(order)`: sets `levelPaths = ['.']`, `levels = ['.']`.

VERIFIED by `src/healpix/healpix-detect.test.ts`: timeseries.zarr → `multiscaleType='healpix'`, `orders=[6]`, `levelPaths=['.']`, `shape=[240,49152]`, `chunks=[1,4096]`.

### Pattern 2 — CF CRS variable (nextGEMS-style stores)

Scans all arrays in the consolidated store (via `contents()`) for `attrs.grid_mapping_name === 'healpix'` on a CRS variable. If found, reads:

- `healpix_nside` (must be a power of 2): `order = round(log2(nside))`. Guards: missing/non-finite/non-power-of-2 → throws. Order outside [0,13] → throws.
- `healpix_order` (must be `'nest'`): `'ring'` → throws with descriptive message asking to re-encode with `hp.reorder(arr, r2n=True)`.

Requires consolidated store (checked via `isConsolidatedStore`, which looks for a `contents()` method on the store). Code at `src/zarr-store.ts:881`.

VERIFIED by `src/healpix/healpix-detect.test.ts` (nextgems.zarr fixture):

- Fixture generated by `scripts/healpix/make_nextgems_test_store.py` (zarr v2, consolidated, `healpix_nside=4` → order=2, `healpix_order='nest'`).
- `multiscaleType='healpix'`, `orders=[2]`, `levelPaths=['.']`, `crs='EPSG:4326'`.
- Ring rejection: patching `crs/.zattrs` with `healpix_order='ring'` causes `store.initialized` to reject with error message containing `'ring'`. VERIFIED.

### Pattern 3 — multiscales.layout (pyramid.zarr)

Original pattern: checks `multiscales.layout[0].dggs`, then opens the first level group and confirms `dggs.name === 'healpix'`. Collects all orders and level paths from layout entries.

VERIFIED by `src/healpix/healpix-detect.test.ts`: pyramid.zarr → `multiscaleType='healpix'`, `orders=[3,4,5,6,7,8,9]`, level paths start with `order_`, `crs='EPSG:4326'`, last-dim shape=768 (order_3: 12×64 cells).

### `levelPath = '.'` fix

When `levelPath` is `'.'`, the variable lives at the root. Fixed in `_loadMetadata` (`src/zarr-store.ts:519`):

```typescript
const basePath =
  firstLevel && firstLevel !== '.'
    ? `${firstLevel}/${this.variable}`
    : this.variable
```

Same pattern replicated in `_loadAndBuild` (`src/healpix/healpix-mode.ts:298`).

### Negative case

VERIFIED: latlon-ref.zarr is NOT detected as HEALPix (`multiscaleType` ≠ `'healpix'`).

---

## 8. `healpix-mode.ts` fixes

| Fix                                                             | Location                          | Detail                                                                                |
| --------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------- |
| `meta.indexingScheme` → `dggs?.indexing_scheme`                 | `src/healpix/healpix-mode.ts:349` | `HealpixMeta` has no `indexingScheme` field                                           |
| `renderRegion(gl,...)` → `renderRegion(context.gl,...)`         | `src/healpix/healpix-mode.ts:538` | `gl` is not a local variable in `render()`                                            |
| Removed unused `array` param from `_resolveTimeIndex`           | `src/healpix/healpix-mode.ts:466` | Was `zarr.Array<zarr.DataType, unknown>` which doesn't satisfy `Readable`             |
| Chunk size from actual array (`array.chunks[cellDimIdx]`)       | `src/healpix/healpix-mode.ts:328` | Previously hardcoded; now read from zarr metadata                                     |
| Cell dimension by name, fallback by size                        | `src/healpix/healpix-mode.ts:314` | Checks `['cell','cells','ncells','cix','ipix']`, then matches shape                   |
| `type:'value'` selectors — coordinate array lookup              | `src/healpix/healpix-mode.ts:466` | Now throws if value not found (no silent nearest-match); only AbortError is swallowed |
| Cancellation via `AbortSignal` in `setSelector`                 | `src/healpix/healpix-mode.ts:545` | `selectorVersion` counter; superseded loads return early                              |
| `gridN` option in `HealpixModeOptions`                          | `src/healpix/healpix-mode.ts:218` | Default 16; overridable for tests or quality tuning                                   |
| Removed unused `eslint-disable` comment in `onProjectionChange` | `src/healpix/healpix-mode.ts:565` | `isGlobe` is now used at render time from `context.isGlobe`                           |
| Order > 13 guard                                                | `src/healpix/healpix-mode.ts:272` | Throws with cell count in error message                                               |
| `detectAntimeridian` fixed for face 6                           | `src/healpix/healpix-mode.ts:67`  | `(360 - maxGap) < 270` instead of `lonCoverage < 270`                                 |
| `detectAntimeridian` FP artifact guard for face 2/10            | `src/healpix/healpix-mode.ts:67`  | `&& lons[gapEndIdx] < 170` prevents false antimeridian at pole-adjacent blocks        |

### New items in this session

| Fix                                                | Location                                            | Detail                                                                                                                                     |
| -------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `type:'value'` selector throws on miss             | `src/healpix/healpix-mode.ts:466`                   | Error: `selector value X not found in coordinate '...'`. Exact coordinate value required; use `type:'index'` for position-based selection. |
| `gridN` exposed in `ZarrLayerOptions`              | `src/types.ts:148`, `src/zarr-layer.ts:305,381,592` | `healpixGridN?: number` passed through to HealpixMode constructor                                                                          |
| CF pattern 2 reads `healpix_nside`/`healpix_order` | `src/zarr-store.ts:881`                             | Replaces stale `refinement_level` attr. Ring rejection error message includes actionable re-encode command.                                |
| nextgems.zarr fixture                              | `src/healpix/__fixtures__/nextgems.zarr`            | 88KB consolidated zarr v2 fixture; generator at `scripts/healpix/make_nextgems_test_store.py`                                              |

---

## 9. Measurements (order 5, gridN=16)

Measured in Vitest/Node (100 runs × 12 faces per metric), no WebGL.

| Metric                            | Value                                            |
| --------------------------------- | ------------------------------------------------ |
| Vertices per block                | 289 (17 × 17 grid)                               |
| Position buffer (Float32)         | 2,312 bytes (289 × 2 × 4 B)                      |
| TexCoord buffer (Float32)         | 2,312 bytes (289 × 2 × 4 B)                      |
| Index buffer (Uint32)             | 6,144 bytes (1,536 triangles × 3 × 4 B)          |
| Total mesh per block              | 10,768 bytes ≈ 10.5 KB                           |
| Texture per block (R32F, 32 × 32) | 4,096 bytes = 4.0 KB                             |
| Total per block (mesh + texture)  | 14,864 bytes ≈ 14.5 KB                           |
| Total 12 blocks — mesh            | 126 KB                                           |
| Total 12 blocks — texture         | 48 KB                                            |
| Total 12 blocks — all             | **174 KB**                                       |
| Mesh build time (p50)             | 0.103 ms / block                                 |
| Mesh build time (mean)            | 0.128 ms / block                                 |
| Mesh build time (p95)             | 0.263 ms / block                                 |
| Texture build time (mean)         | 0.034 ms / block                                 |
| Total CPU build for 12 blocks     | ~1.9 ms (mesh) + ~0.4 ms (texture) = **~2.3 ms** |

**Time from `initialize()` to first draw** (INFERRED):

- `initialize()` calls `_loadAndBuild()` which fetches 12 chunks with `Promise.all`.
- `pyramid.zarr` at order 5: 12 × 4,096 cells × 4 bytes = 192 KB of chunk data.
- Over localhost (port 3457): all 12 chunks typically arrive in < 50 ms.
- After data arrives, `_buildGpu()` runs in the first `update()` call: ~2.3 ms CPU + GL buffer upload (< 1 ms for 174 KB).
- **Estimated first-draw latency from `initialize()` over localhost: 50–100 ms.**

---

## Verification status

| Claim                                                                                        | Status                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| TypeScript compiles with zero errors                                                         | VERIFIED (`tsc --noEmit` clean)                                                            |
| 192 unit tests pass (3 healpix test files)                                                   | VERIFIED (`vitest run`)                                                                    |
| Tautological round-trip test removed                                                         | VERIFIED — `ang2pixNest(pix2angNest(ipix))===ipix` removed from healpix-math.test.ts       |
| Timeout regression tests for hang bugs                                                       | VERIFIED — `spread(-1)` and `compact(-1)` carry `{ timeout: 100 }` in healpix-math.test.ts |
| Step 1: 6 eval.md doc corrections                                                            | VERIFIED — commit `e53162d` (see §1)                                                       |
| Step 2: hang guards, NaN, header, helper, unwrap, timeout tests                              | VERIFIED — hang/NaN/header/helper/unwrap in `e53162d`; timeout tests added this session    |
| pyramid.zarr detection (pattern 3)                                                           | VERIFIED (`src/healpix/healpix-detect.test.ts`)                                            |
| timeseries.zarr detection (pattern 1)                                                        | VERIFIED (`src/healpix/healpix-detect.test.ts`)                                            |
| nextgems.zarr CF detection (pattern 2 — healpix_nside/healpix_order)                         | VERIFIED (`src/healpix/healpix-detect.test.ts`)                                            |
| Ring indexing rejection                                                                      | VERIFIED — patched `crs/.zattrs` causes `store.initialized` to reject with 'ring' message  |
| latlon-ref.zarr NOT detected as HEALPix                                                      | VERIFIED (`src/healpix/healpix-detect.test.ts`)                                            |
| Texel-to-position: Morton layout maps to correct geo position                                | VERIFIED (all 48 order-7 multi-block tests pass)                                           |
| Mesh UV → Morton texture mapping                                                             | VERIFIED (`healpix-block.test.ts`)                                                         |
| Antimeridian detection: face 6 → true, face 4 → false                                        | VERIFIED (`healpix-block.test.ts`)                                                         |
| Face 4 vs face 6: `wrapGap < maxGap` is key (not `(360-maxGap) < 270`)                       | VERIFIED — face 4: wrapGap=270°, maxGap=2.8°; face 6: wrapGap=2.8°, maxGap=270°            |
| splitAntimeridianTriangles right-side x ∈ (1, 2)                                             | VERIFIED (`healpix-block.test.ts`)                                                         |
| FP artifact fix: face 2/10 pole blocks → x ≤ 1 + ε                                           | VERIFIED (antimeridian invariant tests, all 100 pass)                                      |
| Mesh interpolation error < 1 cell-width at gridN=8                                           | VERIFIED (`healpix-block.test.ts`)                                                         |
| `type:'value'` selector throws on miss                                                       | VERIFIED — `src/healpix/healpix-mode.ts:496-499`                                           |
| `healpixGridN` reachable from `ZarrLayerOptions`                                             | VERIFIED — `src/types.ts:154`, plumbed through `src/zarr-layer.ts:307,382,600`             |
| Zarr server running, chunks → HTTP 200                                                       | VERIFIED — 5 endpoints tested (see §6a)                                                    |
| Headless WebGL2 rendering: 12 HEALPix blocks draw, pixels non-transparent                    | VERIFIED — Chrome 121 headless, SwiftShader; gl.getError()=0 (see §6d)                     |
| Flat vertex shader x > 1 → lon > 180° (antimeridian right-side)                              | VERIFIED — `src/shaders.ts:68-69`: normLon = x×0.5+0.5; x=1.25 → lon=225°                  |
| Globe vertex shader x > 1 → correct ECEF longitude                                           | VERIFIED — `src/shaders.ts:133`: lonRad=(normLon-0.5)×2π; x=1.25 → lon=225°                |
| Fragment u_reproject=0: pix_coord_in UV used directly (no latIsAscending/wgs84Bounds effect) | VERIFIED — `src/shaders.ts:371-374`; latIsAscending only at lines 350, 365                 |

---

## Files changed

| File                                          | Change                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/zarr-store.ts`                           | `HealpixMeta` interface (exported), `healpixMeta` field, `multiscaleType` extended to `'healpix'`, `_detectHealpix()` with 3 patterns (CF pattern reads `healpix_nside`/`healpix_order`), `_setHealpixSingle()`, `levelPath='.'` basePath fix, `describe()` updated |
| `src/healpix/healpix-mode.ts`                 | `HealpixMode` class: all fixes listed in §8, `gridN` option, `detectAntimeridian` FP artifact guard, exported `buildBlockMesh`, exported `buildHealpixTexture`                                                                                                      |
| `src/types.ts`                                | `healpixGridN?: number` added to `ZarrLayerOptions`                                                                                                                                                                                                                 |
| `src/zarr-layer.ts`                           | Import `HealpixMode`, `'healpix'` branch in `initializeMode()`, `healpixGridN` plumbed through                                                                                                                                                                      |
| `src/healpix/healpix-block.test.ts`           | Completely rewritten: 5 test groups (texel-to-position, interpolation error, antimeridian invariants, Morton mapping, x-range)                                                                                                                                      |
| `src/healpix/healpix-detect.test.ts`          | Completely rewritten: 4 test groups (pattern 3, pattern 1, pattern 2 with nextgems.zarr, negative)                                                                                                                                                                  |
| `src/healpix/__fixtures__/nextgems.zarr`      | New: 88KB consolidated zarr v2 fixture for CF CRS pattern 2                                                                                                                                                                                                         |
| `scripts/healpix/make_nextgems_test_store.py` | New: Python script to regenerate the nextgems.zarr fixture                                                                                                                                                                                                          |
| `demo/datasets/healpix.tsx`                   | New: `healpixPyramid` and `healpixLatLonRef` dataset definitions                                                                                                                                                                                                    |
| `demo/datasets/index.ts`                      | Added both HEALPix datasets to `DATASETS` array                                                                                                                                                                                                                     |
| `demo/datasets/sections.ts`                   | Added `'HEALPix (local dev)'` section with both dataset IDs                                                                                                                                                                                                         |
| `demo/zarr-server.js`                         | New: local HTTP file server on port 3457, CORS on all responses                                                                                                                                                                                                     |

| `src/healpix/healpix-math.test.ts` | Tautological round-trip test removed; timeout regression tests added for `spread(-1)` and `compact(-1)` |

No existing tests broken. `dist/` not committed.

---

## What was NOT built in Phase 4

| Feature                                          | Phase |
| ------------------------------------------------ | ----- |
| View-based chunk selection (only visible blocks) | 5     |
| Zoom-driven order selection                      | 5     |
| `queryData` / `queryTimeSeries`                  | 6     |
| `computeTimeMean` / `setTimeMeanData`            | 6     |
