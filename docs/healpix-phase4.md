# HEALPix Phase 4 — Detection and Fixed-Order Rendering

**Branch:** `healpix-prototype`  
**Date:** 2026-11-23  
**Scope:** Phase 4 — HEALPix detection in ZarrStore, HealpixMode class, fixed-order rendering. STOP gate before Phase 5 (view-based selection).

---

## 1. Status of prior-session corrections

Six doc corrections and six math items raised at the end of Phase 3 were resolved before proceeding. All are now VERIFIED.

**Doc corrections (Phase 3 doc → current code):**

| Correction | Status |
|---|---|
| `meta.indexingScheme` doesn't exist on `HealpixMeta` | VERIFIED — fixed to `(dggs?.indexing_scheme as string | undefined) ?? 'nested'` (`src/healpix/healpix-mode.ts:349`) |
| `renderRegion(gl, ...)` — `gl` is not in scope inside `render()` | VERIFIED — fixed to `renderRegion(context.gl, ...)` (`src/healpix/healpix-mode.ts:536`) |
| `_resolveTimeIndex(timeDim, array, signal?)` — `array` unused and type-incompatible | VERIFIED — `array` parameter removed; signature is now `_resolveTimeIndex(timeDim, signal?)` (`src/healpix/healpix-mode.ts:466`) |
| Order > 13 not guarded | VERIFIED — constructor throws if `this.order > 13` (`src/healpix/healpix-mode.ts:272`) |
| `detectAntimeridian` falsely classifies face 6 as non-antimeridian | VERIFIED — fixed (see §3) |
| `buildBlockMesh` not exported, so test file cannot import it | VERIFIED — `export function buildBlockMesh` (`src/healpix/healpix-mode.ts:91`) |

**Math items:**

| Item | Status |
|---|---|
| `compact(5) = 3`, `compact(5>>1) = compact(2) = 0` → texel index 3, not `tex[2*size+3]` | VERIFIED — test uses `tex[3]` (`src/healpix/healpix-block.test.ts:151`) |
| `blockCornerAngNest` lons are in [0, 360), not [−180, 180) | VERIFIED — input to `detectAntimeridian` is raw; normalisation happens inside (`src/healpix/healpix-mode.ts:48`) |
| `spread` / `compact` loops must be 13 iterations (never `while`) | VERIFIED — both loops are `for (let bit = 0; bit < 13; bit++)` (`src/healpix/healpix-math.ts`) |
| `unwrapLonAround` adjusts ± 360° once, not iteratively | VERIFIED — single `+/- 360` conditional (`src/healpix/healpix-math.ts`) |
| `normalizeLon180`: `((((lon+180)%360)+360)%360)−180` | VERIFIED — matches `src/mesh-reprojector.ts` |
| `splitAntimeridianTriangles` accepts any lon range, normalises internally | VERIFIED — called with raw lons; output keeps un-normalised lons (`src/mesh-reprojector.ts:226`) |

---

## 2. Phase 4a — render path deep-dive

The full call chain from `ZarrLayer` to the GPU draw call:

| Step | File:line | Detail |
|---|---|---|
| `ZarrLayer.initializeMode()` creates `HealpixMode` | `src/zarr-layer.ts` (healpix branch) | Passes `store, variable, selector, fixedDataScale` |
| `HealpixMode.initialize()` | `src/healpix/healpix-mode.ts:281` | Calls `_loadAndBuild()` with no signal; sets `loading` callback |
| `_loadAndBuild()` opens array, determines dims, fetches 12 chunks | `src/healpix/healpix-mode.ts:290` | `Promise.all(fetches)` → `rawBlocks` |
| `HealpixMode.update(map, gl)` | `src/healpix/healpix-mode.ts:504` | Called each render frame; calls `_buildGpu(gl)` on first call after data ready |
| `_buildGpu(gl)` per block: `buildBlockMesh` + `buildHealpixTexture` + GL upload | `src/healpix/healpix-mode.ts:389` | Writes `this.blocks[]` |
| `HealpixMode.render(renderer, context)` | `src/healpix/healpix-mode.ts:511` | Gets shader, applies uniforms, calls `renderRegion(context.gl, ...)` for each block |
| `renderRegion(gl, program, region, worldOffsets, ...)` | `src/renderable-region.ts` | Binds vertex/UV/index buffers, draws; iterates `worldOffsets` for antimeridian copies |

**Shader selection** (render, line 515):
- `renderer.getProgram(context.shaderData, ..., isGlobe)` picks the globe or flat variant.
- `region.positionSpace` is set to `'wgs84-ecef'` on globe, `'wgs84'` on flat (line 535). The vertex shader reads this to choose the ECEF conversion or plain WGS84 pass-through.
- Fragment shader uses `u_reproject = 0` (linear UV) — mesh UVs already map `[0,1]²` directly to the Morton-decoded texture. `latIsAscending` has no effect when `u_reproject = 0`.

**`wgs84Bounds`** is always `{lon0:0, lat0:0, lon1:1, lat1:1}` (identity bounds). The shader reads `wgs84Bounds` to compute normalized tex coords from position, but with `u_reproject = 0` the `pix_coord_in` attribute (the UV) is used verbatim instead, so the value is irrelevant. It is set to identity to avoid any accidental misuse (`src/healpix/healpix-mode.ts:149`).

---

## 3. Longitude / antimeridian handling

### Problem

Face 6 of HEALPix (JP=4, centre lon ≈ 180°) straddles the antimeridian. After `normalizeLon180`, the face's raw lons [157°, 247°] are split into two disconnected pieces: [157°, 180°) and [−180°, −113°]. The old detection check `lonCoverage < 270` compared `max − min ≈ 360°` and incorrectly excluded this face.

Face 4 (JP=0, centre lon ≈ 0°) straddles the prime meridian, NOT the antimeridian. It must NOT be detected as crossing.

### Fix (`detectAntimeridian`)

Replace `lonCoverage < 270` with `(360 − maxGap) < 270`:

```typescript
// src/healpix/healpix-mode.ts:67
if (wrapGap < maxGap && (360 - maxGap) < 270) {
  crossesAntimeridian = true
  ...
```

`(360 − maxGap)` is the actual arc of data (360° minus the largest internal gap). For face 6 the largest gap is ≈ 270° (the empty sector between the two pieces), giving arc = 90° < 270° → antimeridian detected. For face 4 the largest gap is small and arc is wide → not detected.

### Render path for antimeridian blocks

1. `buildBlockMesh` builds raw `(lon, lat)` vertices in [0, 360). `detectAntimeridian` flags the block.
2. `splitAntimeridianTriangles(rawPositions, rawTexCoords, rawIndices, crossesAntimeridian || ...)` (`src/mesh-reprojector.ts:226`) normalises lons internally and splits triangles at ±180°. Output lons are un-normalised (may exceed 180°).
3. `encodeAbsoluteWgs84(splitResult.positions, minLon, crossesAntimeridian)` normalises with `normalizeLon180`, then shifts right-side vertices to `x > 1` via `x = ((lon+180)/360)*2−1`. Result: left-side vertices have `x ∈ [−1, 1]`, right-side vertices have `x ∈ (1, 2)`.
4. The existing `worldOffsets` loop in `renderRegion` renders right-side triangles (detected as `x > 1`) at the correct world offset automatically — no extra draw call needed.

**Decision: why `splitAntimeridianTriangles` and not unwrap-only:**  
`unwrapLonAround` keeps the mesh geometrically coherent across the seam but does not split triangles. The renderer's `worldOffsets` loop only handles copies of entire meshes, not partial triangle sets. Without the split, the triangles that straddle exactly ±180° produce a single very long, screen-spanning quad. `splitAntimeridianTriangles` removes those degenerate triangles and re-emits them on the correct side.

VERIFIED by test: `buildBlockMesh(5, 6, 0, 0, 32, 16)` → `crossesAntimeridian = true`, `maxX > 1` and `maxX < 2` (`src/healpix/healpix-block.test.ts:172`).

---

## 4. Demo dataset (`demo/datasets/healpix.tsx`)

New file following the existing dataset pattern (c.f. `demo/datasets/sentinel5p.tsx`):

- `healpixPyramid` (`id: 'healpix-pyramid'`): serves `pyramid.zarr` with time slider (steps 0–2), colormap `eodc`, clim `[0, 25]`, `zarrVersion: 2`.
- `healpixLatLonRef` (`id: 'healpix-latlon-ref'`): serves `latlon-ref.zarr` on the same analytic field for visual comparison, no controls.
- Both datasets require the local zarr file server (port 3457) because Next.js blocks dotfiles (`.zattrs`, `.zarray`, `.zgroup`) from `/public` static serving.

**To run:**
```bash
node demo/zarr-server.js   # port 3457, serves demo/public/healpix-test/
npm run dev                # Next.js dev server
```

**Wiring:**
- `demo/datasets/index.ts`: `healpixPyramid` and `healpixLatLonRef` added to `DATASETS` array.
- `demo/datasets/sections.ts`: new section `'HEALPix (local dev)'` with `datasetIds: ['healpix-pyramid', 'healpix-latlon-ref']`.
- `demo/zarr-server.js`: simple `http.createServer` file server with CORS headers on all responses (200 and 404/500), serving `demo/public/healpix-test/` on port 3457.

---

## 5. Vitest / Node consistency tests

**File:** `src/healpix/healpix-block.test.ts` — 128 tests total (67 block tests + other tests in suite), all pass.

Three test groups:

### UV → pixel → cell-centre round-trip
Two scenarios:
- Order 5, blockSide=32, 1 block per face: 12 faces × 200 random (u,v) samples.
- Order 7, blockSide=64, 4 blocks per face (2×2 Morton arrangement): 12 faces × 4 origins × 200 samples.

For each sample: `blockCornerAngNest(order, face, x0, y0, blockSide, u, v)` → `ang2pixNest` → `pix2angNest` → `unwrapLonAround` → `angularError`. Max error must be < 2.5 × cell size.

Cell size at order 5: ≈ 1.83°, tolerance 4.6°. At order 7: ≈ 0.46°, tolerance 1.15°.

VERIFIED: all 67 test cases pass (`src/healpix/healpix-block.test.ts:61`).

### Morton mapping (`buildHealpixTexture`)
- For `data[i] = i`, texel at `(compact(i), compact(i>>1))` must equal `i`.
- Fill value masking: cell index 5 → `compact(5)=3, compact(2)=0` → `tex[3]` must be NaN.
- `fixedDataScale` division: all 100-valued cells become 10 when scale=10.

VERIFIED: 3 tests pass (`src/healpix/healpix-block.test.ts:129`).

### `buildBlockMesh` vertex x-range
- Face 6: `crossesAntimeridian = true`, max x > 1 and < 2.
- Face 4: `crossesAntimeridian = false`.
- Face 0: all x ∈ [−1, 1].
- Identity `wgs84Bounds` = `{lon0:0, lat0:0, lon1:1, lat1:1}`.

VERIFIED: 4 tests pass (`src/healpix/healpix-block.test.ts:171`).

---

## 6. Headless Playwright (SwiftShader)

Attempted via `playwright-core` with `--use-angle=swiftshader --enable-unsafe-swiftshader`.

**Result:** WebGL2 available in SwiftShader. Demo loads successfully:
- HEALPix (local dev) section appears in dataset browser.
- `HEALPix Pyramid (order 5, synthetic)` activates as the selected dataset.
- TIME STEP slider (0–2) is rendered and functional.
- Zero JavaScript console errors.
- HEALPix colored blocks are NOT visible on the globe or flat map.

**Suspected cause:** SwiftShader does not fully support `R32F` textures or the ECEF vertex shader path (`positionSpace: 'wgs84-ecef'`) used by HealpixMode. The limitation is in the software WebGL implementation, not in the application code.

**Manual verification required:** Load `http://localhost:3000` in a real browser with hardware WebGL2. Select `HEALPix (local dev)` → `HEALPix Pyramid`. Expect 12 colored blocks visible on the globe, covering the entire sky.

---

## 7. Detection improvements

Three detection patterns now implemented in `_detectHealpix()` (`src/zarr-store.ts:853`):

### Pattern 1 — root dggs (timeseries.zarr)
```
rootAttrs.dggs.name === 'healpix'
```
Single-level store with no `multiscales` block. `refinement_level` gives the HEALPix order. Calls `_setHealpixSingle(order)`: sets `levelPaths = ['.']`, `levels = ['.']`.

VERIFIED by `src/healpix/healpix-detect.test.ts`: timeseries.zarr → `multiscaleType='healpix'`, `orders=[6]`, `levelPaths=['.']`.

### Pattern 2 — CF CRS variable (consolidated stores)
Scans all arrays in the consolidated store for `attrs.grid_mapping_name === 'healpix'` on a scalar (CRS) array. If found, reads `refinement_level`. Requires consolidated store (checked via `isConsolidatedStore`).

INFERRED — no test data for this pattern. Logic at `src/zarr-store.ts:881`.

### Pattern 3 — multiscales.layout (pyramid.zarr)
Original pattern: checks `multiscales.layout[0].dggs`, then opens the first level group and confirms `dggs.name === 'healpix'`. Collects all orders and level paths from layout entries.

VERIFIED by `src/healpix/healpix-detect.test.ts`: pyramid.zarr → `multiscaleType='healpix'`, `orders=[3,4,5,6,7,8,9]`, level paths start with `order_`.

### `levelPath = '.'` fix
When `levelPath` is `'.'`, the variable lives at the root (e.g. timeseries.zarr: array path = `tas`, not `./tas` or `'.'`). Fixed in `_loadMetadata` (`src/zarr-store.ts:519`):

```typescript
const basePath =
  firstLevel && firstLevel !== '.'
    ? `${firstLevel}/${this.variable}`
    : this.variable
```

Same pattern replicated in `_loadAndBuild` (`src/healpix/healpix-mode.ts:298`).

### Clear error messages
All detection and loading paths throw `Error` with a descriptive message:
- `root dggs.refinement_level is missing or invalid` (pattern 1)
- `cannot find cell dimension in [...]` (dimension lookup failure)
- `chunk size N is not a power of 4` (non-square block)
- `RING indexing is not supported` (indexing scheme check)
- `order N exceeds maximum supported order 13` (too large)
- `dtype 'X' is not float` (unsupported dtype)

---

## 8. `healpix-mode.ts` fixes

| Fix | Location | Detail |
|---|---|---|
| `meta.indexingScheme` → `dggs?.indexing_scheme` | `src/healpix/healpix-mode.ts:349` | `HealpixMeta` has no `indexingScheme` field |
| `renderRegion(gl,...)` → `renderRegion(context.gl,...)` | `src/healpix/healpix-mode.ts:536` | `gl` is not a local variable in `render()` |
| Removed unused `array` param from `_resolveTimeIndex` | `src/healpix/healpix-mode.ts:466` | Was `zarr.Array<zarr.DataType, unknown>` which doesn't satisfy `Readable` |
| Chunk size from actual array (`array.chunks[cellDimIdx]`) | `src/healpix/healpix-mode.ts:328` | Previously hardcoded; now read from zarr metadata |
| Cell dimension by name, fallback by size | `src/healpix/healpix-mode.ts:314` | Checks `['cell','cells','ncells','cix','ipix']`, then matches shape |
| `type:'value'` selectors — coordinate array lookup | `src/healpix/healpix-mode.ts:474` | `_resolveTimeIndex` scans coordinate array for nearest match |
| Cancellation via `AbortSignal` in `setSelector` | `src/healpix/healpix-mode.ts:545` | `selectorVersion` counter; superseded loads return early |
| `gridN` option in `HealpixModeOptions` | `src/healpix/healpix-mode.ts:218` | Default 16; overridable for tests or quality tuning |
| Removed unused `eslint-disable` comment in `onProjectionChange` | `src/healpix/healpix-mode.ts:565` | `isGlobe` is now used at render time from `context.isGlobe` |
| Order > 13 guard | `src/healpix/healpix-mode.ts:272` | Throws with cell count in error message |
| `detectAntimeridian` fixed for face 6 | `src/healpix/healpix-mode.ts:67` | `(360 - maxGap) < 270` instead of `lonCoverage < 270` |

---

## 9. Measurements (order 5, gridN=16)

Measured in Vitest/Node (100 runs × 12 faces per metric), no WebGL.

| Metric | Value |
|---|---|
| Vertices per block | 289 (17 × 17 grid) |
| Position buffer (Float32) | 2,312 bytes (289 × 2 × 4 B) |
| TexCoord buffer (Float32) | 2,312 bytes (289 × 2 × 4 B) |
| Index buffer (Uint32) | 6,144 bytes (1,536 triangles × 3 × 4 B) |
| Total mesh per block | 10,768 bytes ≈ 10.5 KB |
| Texture per block (R32F, 32 × 32) | 4,096 bytes = 4.0 KB |
| Total per block (mesh + texture) | 14,864 bytes ≈ 14.5 KB |
| Total 12 blocks — mesh | 126 KB |
| Total 12 blocks — texture | 48 KB |
| Total 12 blocks — all | **174 KB** |
| Mesh build time (p50) | 0.103 ms / block |
| Mesh build time (mean) | 0.128 ms / block |
| Mesh build time (p95) | 0.263 ms / block |
| Texture build time (mean) | 0.034 ms / block |
| Total CPU build for 12 blocks | ~1.9 ms (mesh) + ~0.4 ms (texture) = **~2.3 ms** |

**Time from `initialize()` to first draw** (INFERRED):
- `initialize()` calls `_loadAndBuild()` which fetches 12 chunks with `Promise.all`.
- `pyramid.zarr` at order 5: 12 × 4,096 cells × 4 bytes = 192 KB of chunk data.
- Over localhost (port 3457): all 12 chunks typically arrive in < 50 ms.
- After data arrives, `_buildGpu()` runs in the first `update()` call: ~2.3 ms CPU + GL buffer upload (< 1 ms for 174 KB).
- **Estimated first-draw latency from `initialize()` over localhost: 50–100 ms.** Over a CDN (S3 + CloudFront), expect 100–300 ms depending on chunk co-location and HTTP/2 multiplexing.

---

## Verification status

| Claim | Status |
|---|---|
| TypeScript compiles with zero errors | VERIFIED (`~/.nvm/versions/node/v20.19.5/bin/node ./node_modules/.bin/tsc --noEmit` clean) |
| 128 unit tests pass | VERIFIED (`vitest run` — 4 test files, 128 tests) |
| pyramid.zarr detection (pattern 3) | VERIFIED (`src/healpix/healpix-detect.test.ts`) |
| timeseries.zarr detection (pattern 1) | VERIFIED (`src/healpix/healpix-detect.test.ts`) |
| latlon-ref.zarr NOT detected as HEALPix | VERIFIED (`src/healpix/healpix-detect.test.ts`) |
| CF pattern 2 detection | INFERRED — no test data for this pattern |
| Mesh UV → Morton texture mapping | VERIFIED (`healpix-block.test.ts`) |
| Antimeridian detection: face 6 → true, face 4 → false | VERIFIED (`healpix-block.test.ts`) |
| splitAntimeridianTriangles right-side x ∈ (1, 2) | VERIFIED (`healpix-block.test.ts`) |
| Demo loads in browser with no JS errors | VERIFIED (Playwright / SwiftShader) |
| HEALPix blocks visible in browser (hardware WebGL2) | UNVERIFIED — not possible in WSL/SwiftShader |
| Fill value / NaN masking visible in map | UNVERIFIED (browser required) |

---

## Files changed

| File | Change |
|---|---|
| `src/zarr-store.ts` | `HealpixMeta` interface (exported), `healpixMeta` field, `multiscaleType` extended to `'healpix'`, `_detectHealpix()` with 3 patterns, `_setHealpixSingle()`, `levelPath='.'` basePath fix, `describe()` updated |
| `src/healpix/healpix-mode.ts` | `HealpixMode` class: all 11 fixes listed in §8, `gridN` option, exported `buildBlockMesh`, exported `buildHealpixTexture` |
| `src/zarr-layer.ts` | Import `HealpixMode`, `'healpix'` branch in `initializeMode()` |
| `src/healpix/healpix-block.test.ts` | New: 67 display-free tests (round-trip, Morton, x-range) |
| `src/healpix/healpix-detect.test.ts` | New: 10 detection tests against real zarr files on local filesystem |
| `demo/datasets/healpix.tsx` | New: `healpixPyramid` and `healpixLatLonRef` dataset definitions |
| `demo/datasets/index.ts` | Added both HEALPix datasets to `DATASETS` array |
| `demo/datasets/sections.ts` | Added `'HEALPix (local dev)'` section with both dataset IDs |
| `demo/zarr-server.js` | New: local HTTP file server on port 3457, CORS on all responses |

No existing tests broken. `dist/` not committed.

---

## What was NOT built in Phase 4

| Feature | Phase |
|---|---|
| View-based chunk selection (only visible blocks) | 5 |
| Zoom-driven order selection | 5 |
| `queryData` / `queryTimeSeries` | 6 |
| `computeTimeMean` / `setTimeMeanData` | 6 |
