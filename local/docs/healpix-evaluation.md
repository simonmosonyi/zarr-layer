# HEALPix Support Evaluation

**Branch:** `healpix-prototype`  
**Date:** 2026-11-17  
**Author:** Claude Code (claude-sonnet-4-6)  
**Scope:** Phases 0–3 — recon, math prototype, test data, evaluation spike. No HealpixMode built yet. STOP gate before Part 2.

---

## Phase 0 — Repo Recon

### ZarrMode interface and RenderContext

VERIFIED (`src/zarr-mode.ts`): `ZarrMode` defines `initialize()`, `update(map, gl)`, `render(renderer, context)`, `dispose(gl)`, `setSelector()`, `onProjectionChange(isGlobe)`, `getCRS()`, `getXYLimits()`, `getMaxLevelIndex()`, `getLevels()`, optional `queryData()`, `queryTimeSeries()`, `computeTimeMean()`, `setTimeMeanData()`, `renderToTile()`.

`RenderContext` carries `gl`, `matrix`, `uniforms`, `colormapTexture`, `worldOffsets`, `customShaderConfig`, `shaderData`, `projectionData`, `mapbox`, `isGlobe`.

### Can UntiledMode's mesh+texture path draw WGS84 absolute vertices?

VERIFIED (`src/untiled-mode.ts:1080–1234`, `src/mesh-reprojector.ts`):

**YES.** The proj4 path in UntiledMode calls `createHybridMesh()` which:

1. Builds an adaptive Delaunay mesh in UV space.
2. Transforms vertices to WGS84 via inverse proj4 → `cached4326Transformer`.
3. Encodes positions as absolute WGS84 normalized `[-1, 1]` coordinates (`encodeAbsoluteWgs84`, `src/mesh-reprojector.ts:133–168`).
4. Uses `drawElements` (indexed draw).

**Antimeridian split:** YES — `splitAntimeridianTriangles()` in `src/mesh-reprojector.ts:179–389`. Guard `validVertex` at line 235 handles degenerate vertices.

**Sampling:** NEAREST filtering for data textures. VERIFIED: `src/zarr-renderer.ts`, `getTextureFormats()` creates `R32F` textures; `webgl-utils.ts:117–138` applies `NEAREST` filtering.

**Conclusion:** A `HealpixMode` can supply its own WGS84 vertex buffer and 2D block textures and plug into the same vertex + fragment shader path without forking the renderer.

### initializeMode and \_getPyramidMetadata

VERIFIED (`src/zarr-layer.ts:577–621`, `src/zarr-store.ts:852–901`):

`initializeMode()` branches on `desc.multiscaleType === 'tiled'` → TiledMode, else → UntiledMode. Adding `'healpix'` requires a new branch here and a new detection path in `_getPyramidMetadata()`.

`_getPyramidMetadata()` currently recognises:

- `multiscales.layout` → zarr-conventions untiled
- `multiscales[0].datasets` with `pixels_per_tile` → OME-NGFF tiled
- `multiscales[0].datasets` without `pixels_per_tile` → OME-NGFF untiled
- Nothing → `multiscaleType = 'none'`

For HEALPix detection: check root attrs for `dggs.name === 'healpix'` or `crs.attrs.grid_mapping_name === 'healpix'` before falling through to existing branches.

### Zarr v3 and consolidated metadata

VERIFIED (`src/zarr-store.ts:260–318`, `src/zarr-utils.ts:25–31`): zarrita reads v2 and v3 via `resolveOpenFunc()`. `withMaybeConsolidatedMetadata` fetches `zarr.json` (v3) or `.zmetadata` (v2). **YES, Zarr v3 is fully supported.**

### Texture normalization

VERIFIED (`src/zarr-layer.ts:60–62`): `fixedDataScale = Math.max(|clim[0]|, |clim[1]|, 1)` at construction. Data is uploaded divided by `fixedDataScale`; the shader multiplies back via `u_dataScale`. Values stay near 0 for `R32F` on mobile GPUs.

---

## Phase 1 — Math and Golden Tests

### Files created

| File                                   | Description                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| `src/healpix/healpix-math.ts`          | `spread`, `compact`, `ang2pixNest`, `pix2angNest`, `blockCornerAngNest` in pure TS   |
| `src/healpix/healpix-math.test.ts`     | 24 Vitest tests                                                                      |
| `src/healpix/__fixtures__/golden.json` | ~5k fixture (2000 ang2pix, 2000 pix2ang, 260 corner entries, orders 0/1/2/4/7/10/13) |
| `scripts/healpix/make_golden.py`       | Generates golden data via healpy (venv at `/tmp/healpix-venv`)                       |

### Test results

VERIFIED: `npx vitest run src/healpix/healpix-math.test.ts` (Node 20 via nvm):

```
 Test Files  1 passed (1)
      Tests  24 passed (24)
   Duration  294ms
```

Coverage: `spread`/`compact` round-trip 0–255; `ang2pixNest` exact integer match against healpy for all 2000 fixture entries; `pix2angNest` within 1e-7 degrees; `blockCornerAngNest` corners within 1e-7 degrees; order >13 throws; seam/pole/base-face-boundary cases.

**Key design insight from the math:** A chunk of 4^m ids aligned at a multiple of 4^m is a 2^m × 2^m square block inside ONE face. Texel `(tx, ty)` holds the value at id `base + spread(tx) + (spread(ty) << 1)`. This means the entire chunk can be uploaded as a 2^m × 2^m R32F texture and sampled by UV (u, v) using de-interleaved coordinates — **no per-fragment ang2pix is needed in GLSL**. The vertex mesh covers the block's geographic corners (via `blockCornerAngNest`), and UV coordinates map directly to texture coordinates. This is significantly simpler than what the previous audit proposed.

---

## Phase 2 — Test Data

VERIFIED: `/tmp/healpix-venv/bin/python scripts/healpix/make_test_data.py` and `convert_to_ds_pyramid.py` both ran without errors. Output under `demo/public/healpix-test/` (gitignored):

| Store             | Size  | Contents                                                                                                                              |
| ----------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pyramid.zarr`    | 48 MB | Orders 3–9, `tas(3, ncells)`, chunks `(1, 4^min(6,k))`, gzip level 1; `crs` scalar; `dggs` attrs per group; root `multiscales.layout` |
| `timeseries.zarr` | 39 MB | Order 6 only, `tas(240, 786432)`, chunks `(1, 4096)`                                                                                  |
| `latlon-ref.zarr` | 60 MB | Regular 0.1° grid, `tas(3, 1800, 3600)` for visual comparison                                                                         |
| `ds_pyramid.zarr` | 55 MB | Development Seed pyramid format: 7 nside groups (8–512), `cell_id`, `parent_offsets` (chunks 4096), `bands/t0..t2`                    |

Field: `tas = 20*cos(lat) + 5*sin(3*lon)*cos(lat)^2 + 2*t`.

Conversion overhead: DS pyramid is 15% larger than dense pyramid (sparse index arrays add overhead; compression cannot recover it). For T=240 bands the DS conversion of a full pyramid would produce approximately 4.4 GB (3 time steps = 55 MB, scaling linearly to 240; INFERRED, not attempted). The dense T=240 single-order store is ~3.8 GB at the same scale — both formats produce large stores for long timeseries.

---

## Phase 3 — Evaluation Spike

### Explorer stack (read-only)

VERIFIED (`/home/simon/work/orbit/zarr-explorer/package.json`, `node_modules/maplibre-gl/package.json`):

- maplibre-gl: **5.24.0** (installed)
- zarrita: `^0.7.3`
- react: `>=17`
- **No deck.gl in explorer at all**

### deck.gl-healpix package versions and deps

VERIFIED (`npm view`):

| Package                                 | Version | License | Peer deps                                                                                                                      |
| --------------------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `@developmentseed/deck.gl-healpix`      | 0.3.1   | MIT     | `@deck.gl/core ~9.3.1`, `@deck.gl/layers ~9.3.1`, `@luma.gl/core 9.3.3`, `@luma.gl/engine 9.3.3`, `@luma.gl/shadertools 9.3.3` |
| `@developmentseed/deck.gl-healpix-tile` | 0.3.1   | MIT     | same + `@deck.gl/geo-layers ~9.3.1`                                                                                            |
| `@developmentseed/deck.gl-healpix-zarr` | 0.3.1   | MIT     | same (no `shadertools`)                                                                                                        |
| `@deck.gl/mapbox` (MapLibre bridge)     | 9.4.1   | MIT     | separate package needed                                                                                                        |

**Peer dep conflict:** `@developmentseed/deck.gl-healpix` pins `@luma.gl/core: "9.3.3"` (exact, no range). `@deck.gl/core 9.3.12` pulls `@luma.gl/core ~9.3.5` (>=9.3.5 <9.4.0). npm refuses to satisfy both: 9.3.3 < 9.3.5. VERIFIED: install without `--legacy-peer-deps` fails with `Could not resolve dependency: peer @luma.gl/core@"9.3.3" from @developmentseed/deck.gl-healpix@0.3.1`. Install succeeds only with `--legacy-peer-deps`, meaning the installed `@luma.gl/core` is a newer 9.3.x that devSeed was not built or tested against. Note: `@deck.gl/core ~9.3.1` itself IS semver-compatible with 9.3.12 (>=9.3.1 <9.4.0); that version range is not the conflict. VERIFIED: install succeeded with `--legacy-peer-deps`; `healpix-ts` warns about Node.js <16 (irrelevant if running modern Node).

**Bundle sizes** (uncompressed source):

| Package                                     | Disk                 |
| ------------------------------------------- | -------------------- |
| `@developmentseed/deck.gl-healpix`          | 604 KB               |
| `@developmentseed/deck.gl-healpix-tile`     | 296 KB               |
| `@developmentseed/deck.gl-healpix-zarr`     | 336 KB               |
| `healpix-ts`                                | 776 KB               |
| All devSeed packages + healpix-ts + zarrita | ~5.8 MB node_modules |

These packages are peer-dep-only distributions. The actual addition to an app bundle is the devSeed source above. `@deck.gl/core` itself is ~1–2 MB gzipped when added to an app that currently has none — a significant new dependency for the explorer. INFERRED: exact tree-shaken size not measurable without a bundler run.

---

### Route (i) — `HealpixZarrTileLayer` with our DS pyramid data

**How it works:** `HealpixZarrTileLayer` reads `ds_pyramid.zarr` (Zarr v3). It reads root metadata to get available nsides; selects `nside = 2^round(zoom + nsideOffset)` (default `nsideOffset=5`); per tile fetches `parent_offsets[p:p+2]` then `cell_id` and each `bands/<name>` over that row range.

VERIFIED from `src/zarr/zarr-pyramid.ts`:

- Zarr v3 only (`zarr.open.v3`); our `convert_to_ds_pyramid.py` wrote Zarr v2 — **our bug, not the format's**. The DS pyramid must be regenerated as Zarr v3 using zarrita (Python zarr v3 API) before route (i) can be tested. VERIFIED: our test data is Zarr v2 and is incompatible.
- Bands are static named arrays. Time dimension: **not supported natively**. For T=240 we would need 240 band arrays (`t0`..`t239`). Per tile, one displayed band costs 4096 cells × 4 bytes = **~16 KB** (not 3.9 MB). The 3.9 MB figure applies only if all 240 bands are fetched simultaneously per tile (4096 × 240 × 4 bytes), which is not required. In practice only the current time-step band is fetched (~16 KB/tile per step), but scrubbing requires naming a different band per step and invalidating the tile cache on every change — an awkward fit for a time-scrubbing UI.
- Conversion step needed: `convert_to_ds_pyramid.py` already takes ~seconds for 7 orders with 3 time steps. For T=240 bands and all orders this scales to minutes.

**Props used:** `url`, `bands` (string array naming bands to display), `nsideOffset`, `rescaleMin`, `rescaleMax`, `colorMap` (256×4 Uint8Array), `filterMin`, `filterMax`, `shaderModules`, `onMetadata`.

**Criteria against must-haves:**

| Criterion                                 | Result                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| MapLibre flat (via MapboxOverlay)         | ✅ INFERRED — `@deck.gl/mapbox` MapboxOverlay works with MapLibre >=3                 |
| ≥240 time steps without one-band-per-step | ❌ DS format maps time to static bands; 240 bands per tile is impractical             |
| Reads dense layout or cheap adapter       | ❌ Requires DS pyramid conversion (write new Zarr v3 store); layout 1/2 not supported |
| Click value lookup                        | ✅ deck.gl picking module used in `HealpixCellsPrimitiveLayer`                        |
| Colormap control                          | ⚠️ 256-entry RGBA `Uint8Array` LUT — different API from zarr-layer's hex array        |
| Fill value                                | ✅ via `filterMin`/`filterMax` to discard out-of-range values                         |

**Effort:** Medium. Building a DS conversion pipeline and keeping it in sync with real data sources (nextGEMS layout 1/2 → DS format) is non-trivial. No time dimension support without a redesign of the DS spec.

---

### Route (ii) — `HealpixTileLayer` with our own `getTileData`

**How it works:** `HealpixTileLayer` calls `getTileData({ index: { x, y, z }, signal })`. The tile index encodes `z = log2(nside_data)`, `y = log2(nside_partition)`, `x = parent_cell`. We write `getTileData` to read from our dense `pyramid.zarr`:

```typescript
async function getTileData({ index, signal }) {
  const { x: parentCell, z: dataOrder } = index as HealpixTileIndex;
  // parent_levels = 6, so nside_partition = nside / 64
  const chunkCells = Math.min(4 ** 6, 4 ** dataOrder); // = 4096 for order ≥ 6
  const chunkStart = parentCell * chunkCells;
  const timeIdx = currentTimeIndex; // from UI state
  const arr = await openLevel(`order_${dataOrder}`);
  const chunk = await zarr.get(arr, [timeIdx, slice(chunkStart, chunkStart + chunkCells)]);
  return { nside: 2 ** dataOrder, cellIds: ..., values: chunk.data, bands: ['tas'] };
}
```

Each Zarr chunk at order k with chunk size 4^min(6,k) is exactly one tile at partition level 6 — a perfect 1:1 mapping. Time scrubbing changes `currentTimeIndex` and calls `layer.refreshTileData()`.

**Props used:** `getTileData`, `rescaleMin`, `rescaleMax`, `colorMap`, `filterMin`, `filterMax`, `shaderModules`, `nsideOffset`, `onStats`.

**Criteria:**

| Criterion                         | Result                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| MapLibre flat (via MapboxOverlay) | ✅ INFERRED                                                                             |
| ≥240 time steps                   | ✅ Change `currentTimeIndex`, call `refreshTileData()` — only current-time data fetched |
| Reads dense layout                | ✅ directly reads `(time, cell)` chunks with zarrita — no conversion                    |
| Click value lookup                | ✅ deck.gl picking; `index.x` gives parent cell; exact cell via `ang2PixNest`           |
| Colormap control                  | ⚠️ 256-entry RGBA `Uint8Array` — requires adapter from zarr-layer's colormap format     |
| Fill value                        | ✅ via `filterMin`/`filterMax`                                                          |

**Missing vs zarr-layer:**

- No zarrita bundled in deck.gl-healpix; we bring our own (zarrita is already in explorer)
- `queryTimeSeries`: must implement manually (ang2pixNest → fetch chunk → extract value across time range)
- No `computeTimeMean` equivalent
- Loading state callback: `onStats` gives tile/cell counts but not the same `onLoadingStateChange` interface
- Globe (MapLibre globe): deck.gl `@deck.gl/mapbox` MapboxOverlay supports flat Mercator and optionally globe via `GlobeView`. Whether `HealpixCellsLayer` correctly handles MapLibre globe is UNVERIFIED — no globe-specific coordinate system is set in the devSeed layer source (no `COORDINATE_SYSTEM.LNGLAT_OFFSETS` override), so it defaults to deck.gl's standard `LNGLAT` which renders in flat Mercator. MapLibre globe support is INFERRED uncertain.

**Effort:** Medium-high. ~3–5 days to wire up:

- Write `getTileData` with zarrita (< 50 lines)
- Adapt color pipeline to zarr-layer colormap format (~20 lines)
- Add MapboxOverlay to explorer (~10 lines)
- Implement `queryTimeSeries` manually (~80 lines)
- Integrate loading state, opacity, selector into explorer UI

Plus: add `@deck.gl/core`, `@deck.gl/geo-layers`, `@deck.gl/layers`, `@deck.gl/mapbox`, `@luma.gl/*`, `@developmentseed/deck.gl-healpix`, `@developmentseed/deck.gl-healpix-tile` to explorer — a large dependency addition not currently in the project.

---

### Route (iii) — `HealpixCellsLayer` with direct data supply

**How it works:** Caller supplies `cellIds: Uint32Array`, `values: Float32Array`, `nside`, and optionally `frames: [{ values }, ...]` with `currentFrame` for animation. All data must be in memory.

**Time handling:** `frames` array with `currentFrame`. All 240 frames of `Float32Array` data must be in memory simultaneously. For global order-6 (786k cells): 786,432 × 240 × 4 bytes ≈ **754 MB** in memory at once — impractical for dense global data. For sparser datasets or small regions this would work.

**Criteria:**

| Criterion                | Result                                                                       |
| ------------------------ | ---------------------------------------------------------------------------- |
| MapLibre flat            | ✅ INFERRED                                                                  |
| ≥240 time steps (global) | ❌ 754 MB in-memory for all frames at order 6; impractical                   |
| Reads dense layout       | ⚠️ Requires pre-loading all visible cells into typed arrays                  |
| Click value lookup       | ✅ deck.gl picking; cell index retrievable from picked object                |
| Colormap/clim            | ⚠️ 256-entry RGBA LUT only; no shader `add_offset`/`scale_factor` CF support |

This route is best for small sparse datasets or static single-frame rendering. It is **not suitable** as the primary path for large time-series climate data.

---

### GridLook Analysis

VERIFIED (cloned `https://github.com/d70-t/gridlook` → `/tmp/gridlook-d70` and `GRID4EARTH/gridlook` → `/tmp/gridlook-g4e`).

**HEALPix detection** (`src/lib/data/gridTypeDetector.ts`):

1. `crs.attrs["grid_mapping_name"] === "healpix"` — CF-style CRS variable (our `pyramid.zarr` uses this)
2. `metadata.dggs.name === "healpix"` — zarr-conventions DGGS object on group
3. Fallback: infer from `ncells = 12 * nside^2` (derive nside, compute `level = log2(nside)`)

**Level selection — updated:** PR #235 (`cda2ee8`) "zoom-driven level selection and view-based loading" was **MERGED** into `GRID4EARTH/gridlook`. GridLook NOW has both zoom-driven level selection and viewport-based chunk culling. VERIFIED (read `/tmp/gridlook-d70-full/`):

- **Level selection** (`src/lib/data/levels.ts`, `src/composables/useLevelSelection.ts`): `selectLevel()` picks order by `metersPerPixel` from the camera. Hysteresis of `DEFAULT_HYSTERESIS_ORDERS = 0.35` prevents flip-flopping when hovering near a level boundary. `DEFAULT_MAX_LEVEL_CELLS = 12·4^10` caps the auto-selected level; `DEFAULT_MAX_VIEW_CELLS = 12·4^8` caps view-loaded levels.

- **View-based chunk culling** (`src/lib/grids/healpixWindow.ts`, `sortedCells.ts`): `healpixViewBlocks()` calls `footprintBlocks()` which samples the viewport bounding box with ~4 samples per block side (via `lonLatToHealpix()`), yielding visible block ids at the selected order. Blocks are sorted nearest-first from camera center. `HEALPIX_BLOCK_DEPTH = 6` means blocks are chunks at order `level − 6` (matching our pyramid.zarr chunk size of `4^6 = 4096` cells). The cell budget shrinks automatically when the view contains more blocks than `maxBlocks`.

- **Pitfalls:** Hysteresis means the displayed level may be one step coarser than the camera zoom suggests, until zoom moves past the threshold. Budget capping means distant or small tiles may not render at all during pan. The sampling approach (not exact intersection) can miss narrow tiles near corners.

The level-selection and view-based patterns from GridLook are the reference for HealpixMode Phase 5. The earlier evaluation note that GridLook lacked zoom-driven selection is superseded by the merged PR.

**Mesh building** (`src/lib/grids/healpixCalculations.ts`, `healpix.worker.ts`):

- One mesh per face (12 total), 65×65 vertices computed in a Web Worker.
- Worker uses `healpix-geo` WASM library (`grid.vertex(ipix, u, v)` for each vertex).
- Triangulation: Delaunay-style with AC/BD diagonal choice based on distance.
- UV texture coordinates map face-local (u, v) ∈ [0,1]² to the data texture.
- **Data texture:** `buildHealpixTexture()` builds a 2D nside×nside float texture per face, populated as: face-local `(ix, iy) → texel at (ix, iy)` using the NESTED compact/spread mapping. Exactly the same 2D block texture approach I identified from the math.
- Sparse cells supported via a `cells` coordinate array.
- **Antimeridian handling:** `createWrappedProjectionMesh()` / `setupProjectionGeometryWrap()` in `src/lib/projection/projectionEdgeQuality.ts` — projection-wrap geometry created for faces spanning ±180.

**Technology:** Vue 3 + Three.js (WebGLRenderer), NOT MapLibre. Cannot be reused as a MapLibre layer. File paths confirmed:

- `src/ui/grids/Healpix.vue` — Vue component, 950+ lines
- `src/lib/grids/healpixCalculations.ts` — mesh geometry and texture building
- `src/lib/grids/healpix.worker.ts` — Web Worker for heavy geometry
- `src/lib/grids/healpixWorkerProtocol.ts` — worker message protocol
- `src/lib/data/gridTypeDetector.ts` — DGGS detection pipeline

**Key design patterns to adopt for native HealpixMode:**

1. 2D nside×nside block texture per chunk (not 1D): texel (tx, ty) = compact(id & ...), compact(id >> 1 & ...)
2. 65×65 vertex mesh per face is equivalent to our per-block mesh: same approach, different granularity
3. Web Worker for mesh building (we should do the same for large orders)
4. `cropDenseToData: true` shrinks the mesh to only the occupied data rectangle — reduces overdraw

**Library:** `healpix-geo` (Apache-2.0, v0.3.3, WASM, `npm view healpix-geo`: GRID4EARTH/healpix-geo.git). Used for `grid.vertex(ipix, u, v)` — equivalent to our `blockCornerAngNest`. We already have `blockCornerAngNest` in pure TS (Phase 1) so healpix-geo is not needed.

---

### JS Math Libraries

| Library           | Version | License    | API                                                                                                         | Notes                                                                                                                                          |
| ----------------- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `healpix-ts`      | 1.1.0   | MIT        | `ang2PixNest`, `pix2AngNest`, `pix2LonLatNest`, `cornersNestLonLat`, `queryDiscInclusiveNest`, bbox queries | VERIFIED installed. Pure TS, no WASM. 465KB package. Max order: limited by JS float precision, effectively ≤13. Forked from `@hscmap/healpix`. |
| `@hscmap/healpix` | 1.4.12  | MIT        | Similar to healpix-ts                                                                                       | Older, same math basis.                                                                                                                        |
| `healpix-geo`     | 0.3.3   | Apache-2.0 | `Grid({ level, scheme })`, `grid.vertex(ipix, u, v)`, `grid.replace()`                                      | WASM binary (GRID4EARTH). Used by gridlook. Richer API for mesh generation. Apache-2.0 requires attribution.                                   |

**Our Phase 1 math (`healpix-math.ts`)** covers the same ground as healpix-ts with 24/24 test passes against healpy golden data. No new npm dependency is needed in zarr-layer for math if we keep our own implementation.

---

### Public HEALPix Zarr Stores

VERIFIED (from README files; no data downloaded):

No example URLs were found in the devSeed package READMEs installed locally. INFERRED from the background facts:

| Store                             | URL style                 | Layout                                              | Compatible routes                      |
| --------------------------------- | ------------------------- | --------------------------------------------------- | -------------------------------------- |
| nextGEMS/easy.gems                | `s3://...` or Pangeo STAC | Style 1: `(time, cell)`, `crs` var, `healpix_nside` | Route ii (custom getTileData), Route c |
| GRID4EARTH HEALPix-convert output | GitHub releases           | Style 2: zarr-conventions DGGS                      | Route ii, Route c                      |
| Development Seed example stores   | (not found in README)     | Style 3: DS pyramid (Zarr v3)                       | Route i                                |

Our `pyramid.zarr` test data uses a hybrid of Styles 1 and 2 (CF `crs` variable + zarr-conventions `dggs` attrs). Our detection logic covers both.

---

## Evaluation Criteria Table

**Must-have** (required to ship):

| Criterion                                 | Route (i) HealpixZarrTileLayer  | Route (ii) HealpixTileLayer+own reader | Route (iii) HealpixCellsLayer | Route (c) Native HealpixMode |
| ----------------------------------------- | ------------------------------- | -------------------------------------- | ----------------------------- | ---------------------------- |
| Works on MapLibre flat                    | ✅ INFERRED                     | ✅ INFERRED                            | ✅ INFERRED                   | ✅ (same as existing modes)  |
| ≥240 time steps usable                    | ❌ bands=time impractical       | ✅ per-step tile reload                | ❌ 754MB in-memory            | ✅ same as untiled selector  |
| Reads dense layout (no forced conversion) | ❌ requires DS format (Zarr v3) | ✅ direct chunk access                 | ⚠️ in-memory pre-load         | ✅ native                    |
| Click value lookup                        | ✅ deck.gl picking              | ✅ deck.gl picking                     | ✅ deck.gl picking            | ✅ ang2pixNest → queryData   |
| Colormap control                          | ⚠️ RGBA LUT (different API)     | ⚠️ RGBA LUT (different API)            | ⚠️ RGBA LUT (different API)   | ✅ same as existing layer    |
| Fill value / NaN masking                  | ✅ filterMin/filterMax          | ✅ filterMin/filterMax                 | ✅ filterMin/filterMax        | ✅ existing path             |

**Should-have:**

| Criterion                          | Route (i)                | Route (ii)               | Route (iii)              | Route (c)                   |
| ---------------------------------- | ------------------------ | ------------------------ | ------------------------ | --------------------------- |
| MapLibre globe (poles correct)     | ❓ UNVERIFIED            | ❓ UNVERIFIED            | ❓ UNVERIFIED            | ✅ ECEF path already exists |
| Custom shader hooks                | ✅ `shaderModules`       | ✅ `shaderModules`       | ✅ `shaderModules`       | ✅ `customFrag`             |
| No conversion step needed          | ❌ DS pyramid required   | ✅                       | ⚠️ in-memory             | ✅                          |
| queryTimeSeries                    | ❌ must write manually   | ❌ must write manually   | ❌ must write manually   | ✅ same pattern as untiled  |
| `onLoadingStateChange` integration | ❌ different API         | ❌ different API         | ❌ different API         | ✅ same pattern             |
| scale_factor / add_offset (CF)     | ❌ not supported         | ❌ not supported         | ❌ not supported         | ✅ existing shader uniform  |
| Bundle size acceptable             | ❌ deck.gl: +1–2 MB gzip | ❌ deck.gl: +1–2 MB gzip | ❌ deck.gl: +1–2 MB gzip | ✅ no new deps in this repo |
| Maintenance / stability            | ⚠️ 0.3.1, peer dep lag   | ⚠️ same                  | ⚠️ same                  | ✅ EODC controls            |

---

## Evidence Summary

### Why deck.gl routes are problematic

1. **Integration surface is wide:** The devSeed colormap is a 256-entry RGBA `Uint8Array` LUT; zarr-layer uses a hex/RGB array. The explorer's `onLoadingStateChange`, `clim`, `opacity`, `setColormap`, and `selector` interfaces all need adapters. CF `scale_factor`/`add_offset` and fill-value handling are absent in devSeed layers and must be reimplemented on top. The benefit of using a ready-made layer disappears once every seam requires a custom adapter.

2. **Globe support unconfirmed (routes (ii)/(iii)):** `HealpixCellsLayer` and `HealpixTileLayer` use deck.gl's default `LNGLAT` coordinate system. Whether they render correctly on a MapLibre globe (3D sphere via `MapboxOverlay`) is UNVERIFIED. The zarr-layer globe path (`VERTEX_WGS84_TO_ECEF` + `PROJECT_MAPLIBRE_ECEF`) is VERIFIED to handle poles and the antimeridian for WGS84 vertex meshes (used by EQUI7GRID data today).

3. **Dependency conflict:** deck.gl is not in the explorer. Adding `@deck.gl/core` + `@deck.gl/layers` + `@deck.gl/geo-layers` + `@deck.gl/mapbox` + `@luma.gl/*` adds a substantial bundle. The peer dep conflict — devSeed pins `@luma.gl/core 9.3.3` exact while `@deck.gl/core 9.3.12` pulls `~9.3.5` — requires `--legacy-peer-deps` and results in a mismatched luma.gl installation. VERIFIED.

4. **Time dimension:** Route (i) cannot do 240-step scrubbing at all — the DS format has no time axis, only static named bands. Routes (ii) and (iii) can manage time, but require writing the entire data loading path ourselves (negating the benefit of using the devSeed packages for data loading). Route (ii) time scrubbing is feasible (~3–5 days); this is not a primary failure reason for route (ii).

5. **Click queries and time series:** Routes (i)–(iii) would need `queryTimeSeries` reimplemented from scratch. Route (c) reuses the existing pattern.

### Why Route (c) — native HealpixMode — is the right choice

1. **2D block texture approach** (key insight from Phase 1): Each NESTED chunk is a 2^m × 2^m square block within one face. Uploading it as a 2D R32F texture and sampling by UV uses the existing fragment shader path unchanged — no per-fragment ang2pix in GLSL. GridLook uses exactly this approach (confirmed from code).

2. **Mesh per chunk:** `blockCornerAngNest` (Phase 1, tested) computes WGS84 corners. The existing `VERTEX_WGS84_TO_ECEF` + antimeridian splitter handle poles and ±180 seams already.

3. **Time dimension:** Selector over the time axis works identically to untiled mode — change `selector.time`, reissue chunk requests.

4. **Reuses everything:** colormap, clim, opacity, fill value, scale_factor, add_offset, globe, loading state, queryData, queryTimeSeries — all existing infrastructure.

5. **No new npm dependencies:** Our math is pure TypeScript, 24/24 tests verified against healpy.

6. **Effort:** Realistically ~3–4 weeks for Phase 4+5+6 (detection, rendering at fixed level, view-based selection, queries). Route (ii) can be wired with zarrita in ~3–5 days. Native HealpixMode is NOT the lower-effort option — it is the higher-quality option. The argument for route (c) is integration: zarr-layer's globe ECEF path, loading state, colormap, fill-value, scale/offset, and query interfaces all work out of the box. Replicating them on top of deck.gl requires adapters at every seam, and globe support remains uncertain.

---

## Recommendation

**Recommendation: Route (c) — build `HealpixMode` natively in zarr-layer, using GridLook as the design reference.**

### Implementation strategy (Phase 4+5+6 outline, for decision)

#### Rendering model (Phase 4)

One mesh + one R32F 2D texture per chunk block:

- Block at chunk index `c` at order `k` with chunk cells `4^m`: face = `c >> (2*(k-m))`, block-local origin `(x0, y0)` from `compact(c & ...)`.
- Texture: `2^m × 2^m`, texel `(tx, ty)` = value at `base + spread(tx) + (spread(ty) << 1)`.
- Mesh: subdivided quad (e.g. 9×9 vertices for order ≤8, 17×17 for higher) built by `blockCornerAngNest` at fractional (u, v). Finer subdivision near poles and face 6 edges.
- Fragment shader: UV from rasterizer → texture sample (NEAREST). No new shader code needed.
- Antimeridian: face 6 at the equatorial band (`face=6` has JP[6]=4, straddles lon=180°). Detect by checking if any mesh vertex has |lon-180| < threshold and split using existing `splitAntimeridianTriangles`.

#### Detection (Phase 4)

In `_getPyramidMetadata()`, check before existing branches:

```
if (rootAttrs.dggs?.name === 'healpix' || crs?.attrs?.grid_mapping_name === 'healpix')
  → multiscaleType = 'healpix'
```

Read `refinement_level` from `dggs` or `log4(ncells/12)` from array length. Build a `healpixMeta` descriptor: `{ order, nside, chunkCells, chunkM, levels: [...] }`.

#### View-based level + chunk selection (Phase 5)

`order = clamp(round(zoom + OFFSET), minOrder, maxOrder)` where `OFFSET = 6` (layer option). Latitude correction: `+= floor(log2(1/cos(viewCenter.lat * pi/180)))` for lat > 60°.

Visible chunks: hierarchical traversal from the 12 base faces (order 0), descend if the face's lon/lat bounding box (8 corners via `blockCornerAngNest` at u,v ∈ {0, 0.5, 1}²) intersects the padded viewport. Stop at target chunk order `j = order - m`. Use same `AbortController`/`selectorVersion` guards as existing modes.

Face 6 meridian: when the viewport spans ±180, include face 6 chunks without unwrapping (the antimeridian split in rendering handles it).

#### Queries (Phase 6)

`queryData` at a Point: `ang2pixNest(order, lon, lat)` → chunk index → fetch → extract value + apply scale/offset/fill. Return `{ cell_id, lon_center, lat_center, value }`. `queryTimeSeries` at a Point: same but iterate time dimension exactly as `UntiledMode.queryTimeSeries`.

---

## Files Changed by Phase 1–2 (existing files untouched)

**New files only:**

- `src/healpix/healpix-math.ts`
- `src/healpix/healpix-math.test.ts`
- `src/healpix/__fixtures__/golden.json`
- `scripts/healpix/make_golden.py`
- `scripts/healpix/make_test_data.py`
- `scripts/healpix/convert_to_ds_pyramid.py`
- `docs/healpix-evaluation.md` (this file)
- `.gitignore` (appended `demo/public/healpix-test/`)

**No existing files were modified.** dist/ was not staged or committed.

---

## Appendix: Known Limitations of This Evaluation

1. **No browser test:** This is a WSL environment without a display. The deck.gl routes were evaluated from code reading and npm metadata, not from running a Vite dev server and opening a browser. All deck.gl route assessments of rendering behaviour are INFERRED from README + source code.

2. **Globe support for deck.gl routes:** Whether `HealpixCellsLayer` renders correctly on a MapLibre globe (3D sphere) is UNVERIFIED. The package README does not mention globe support. INFERRED: flat Mercator only.

3. **Performance:** Frame time, time-to-first-render, and cells-per-view benchmarks could not be measured without a running browser. All performance claims are INFERRED from the architecture.

4. **nextGEMS public stores:** No confirmed public URLs were found in the installed package READMEs. Access to nextGEMS/easy.gems Zarr stores was not attempted (network scope constraint).

5. **healpix-ts max order:** README implies it handles orders used in astronomy (≥13). Our test data goes to order 9. INFERRED safe for order ≤13 based on the same math foundations as our verified implementation.

---

_All claims are marked VERIFIED (confirmed by running code or reading files with line citations) or INFERRED (reasoned from context). No claim is marked VERIFIED unless the supporting evidence is in the same session._
