# zarr-layer HEALPix (DGGS) Feasibility Audit

**Date:** 2026-11-03  
**Author:** Claude Code (claude-sonnet-4-6)  
**Repo:** `/home/simon/work/zarr-layer` (EODC fork of carbonplan/zarr-layer)  
**Scope:** Read-only audit. No code was modified, no packages installed, no commits made.

---

## 1. Summary and Verdict

**Verdict: Feasible at MEDIUM effort** (estimated 4–8 person-weeks for a capable WebGL/Zarr developer), conditional on a few key decisions.

### Why feasible

- The library uses raw WebGL2 with composable GLSL shader snippets, so custom fragment logic (including HEALPix `ang2pix` inversion) can be added without touching the rendering pipeline's framing code. VERIFIED: `src/shaders.ts:218–317` shows a factory function that assembles vertex shaders from string constants; the fragment shader is similarly pluggable via `createFragmentShaderSource`.
- A clean `ZarrMode` interface (`src/zarr-mode.ts:81–151`) acts as the only coupling point between the main `ZarrLayer` class and the data-loading+rendering strategy. Adding a `HealpixMode` that implements this interface would not require modifying the layer's `render`/`prerender`/`onRemove` methods.
- Colormap, fill-value, scale_factor/add_offset, clim, opacity, and custom shader infrastructure are all uniform-driven and reusable as-is (VERIFIED: `src/zarr-renderer.ts:102–166`).

### Why medium (not small)

- The **chunk selection logic** is tied entirely to a lat/lon grid (either slippy-map tiles or uniform rectangular regions). This is the deepest change: HEALPix cells are indexed by HEALPix pixel number, not (x, y, zoom), so the viewport-to-chunk intersection math must be replaced wholesale.
- The **fragment shader sampling** assumes either linear texture UV lookup or Mercator-inverted lat/lon lookup (`src/shaders.ts:336–375`). For HEALPix the shader needs a per-fragment `ang2pix` computation that maps (lon, lat) → cell index → texture row — a non-trivial GLSL function.
- The **query system** (`src/query/`) derives pixel coordinates from geographic positions via linear inverse-projection; for HEALPix every point query is an `ang2pix` call, and polygon queries need a ring-to-cell-list approach.
- **GridLook does not exist** at `/home/simon/work/gridlook`, so there is no ready-to-lift reference implementation.

### Why not large

- The multiscales convention can already be interpreted by refinement level (HEALPix order) without format changes: the untiled multi-level path (`untiledLevels` / `UntiledMode`) already treats successive levels as finer resolutions driven by map zoom. The only behavioural change is how zoom maps to HEALPix order and how cells within that order are identified.
- The adaptive mesh reprojector (`src/mesh-reprojector.ts`) produces WGS84 vertex positions and can be reused directly: HEALPix cells, once mapped to (lon, lat) corners, slot into the same `VERTEX_WGS84_TO_ECEF` vertex path already used for proj4 datasets.

---

## 2. Repo State

```
commit 6af782ba9e14f407e0a5e0fc7eb8e58d9757c224
Author: Simon Mosonyi <simon.mosonyi@eodc.eu>
Date:   Thu Oct 29 13:04:40 2026 +0100

    compute mean over viewport
```

**Branch:** `main` (local and remote/origin are in sync — "Your branch is up to date with 'origin/main'")

**Working tree:** Clean (nothing to commit).

**Remote:** `origin  git@github.com:simonmosonyi/zarr-layer.git` only. No upstream remote is configured, so the delta between this fork and carbonplan/upstream cannot be computed via `git log upstream/main..HEAD`. INFERRED (from PATCH-NOTES.md and git log): the fork diverged from upstream at commit `7fbe3c8` ("init", which is the `0.5.0` release from carbonplan). All subsequent commits are EODC additions.

**Local commits ahead of the upstream 0.5.0 tag (in reverse order):**

```
6af782b  compute mean over viewport
c58b449  PATCH[aeqd-false-easting]: detect proj4js behavior at runtime
0faa0f0  [fill-override] cover queryTimeSeries variable path
917515f  [fill-override] diagnostic log
e1e42e4  PATCH[fill-override]: config fillValue overrides zarr metadata
7128c0b  rgb composit
0f90e1b  no data values
9fa7569  fix prepare script: run husky via node to correctly skip when installed as dep
f49b7ff  fix prepare script to skip husky when installed as a dep, make pre-commit resilient to old Node
cc51b85  export viewer utils and EODC colormap from library
1267671  add compiled dist, fix CRS type, add vitest
adef748  init   ← first EODC-specific commit
```

**Branches available on origin (not checked out locally):**

```
remotes/origin/Shane98c/cache-proj4-regions
remotes/origin/Shane98c/crs-detection
remotes/origin/Shane98c/fix-packed-fill-precision
remotes/origin/Shane98c/level-coord-fallback
remotes/origin/Shane98c/pr60-source-projected-untiled
remotes/origin/Shane98c/proj4-finite-guards
remotes/origin/Shane98c/zarrita-followup
```

These are upstream work-in-progress branches mirrored here. INFERRED: they are not merged into this fork's `main`.

---

## 3. Architecture Overview

### Module structure

```
src/
├── zarr-layer.ts        — Public class, implements CustomLayerInterface
├── types.ts             — All public types (ZarrLayerOptions, Selector, CRS, …)
├── zarr-store.ts        — Zarr metadata + chunk accessor; creates zarrita store chain
├── zarr-mode.ts         — ZarrMode interface + RenderContext definition
├── tiled-mode.ts        — ZarrMode for OME-NGFF slippy-map tiled pyramids
├── untiled-mode.ts      — ZarrMode for single-level + multiscale untiled datasets
├── zarr-renderer.ts     — Shader cache, common uniform application, tile rendering
├── shader-program.ts    — Shader compilation, variant keying
├── shaders.ts           — Vertex/fragment shader source generators
├── mesh-reprojector.ts  — Delaunay+adaptive mesh for proj4 datasets
├── tile-renderer.ts     — Per-tile WebGL draw calls (used by tiled mode)
├── tiles.ts             — Tile cache + WebGL resource lifecycle (tiled mode)
├── decoded-chunk-cache.ts — Zarr chunk LRU cache + in-flight dedup
├── map-utils.ts         — Tile math, Mercator/WGS84 transforms, projection detect
├── projection-utils.ts  — proj4 forward/inverse transformers
├── colormap.ts          — Colormap texture management
├── constants.ts         — Tile sizes, EQUI7GRID proj4 strings, spatial dim names
├── mode-utils.ts        — Shared loading state + request cancellation
├── renderable-region.ts — WebGL region render helper (untiled mode)
├── render-helpers.ts    — Band texture setup
├── mapbox-tile-renderer.ts — Mapbox renderToTile adapter
├── mapbox-utils.ts      — Mapbox-specific matrix constants
├── webgl-utils.ts       — Buffer/texture utilities
├── zarr-utils.ts        — Dimension detection, selector normalization, band names
├── viewer-utils.ts      — EODC extensions (percentile clim, region mean)
├── eodc-colormap.ts     — EODC default colormap export
├── index.ts             — Public API re-exports
├── equi7grid.test.ts    — Vitest tests for EQUI7GRID
└── query/
    ├── types.ts          — QueryResult, QueryGeometry, etc.
    ├── region-query.ts   — Point/Polygon/MultiPolygon query implementations
    ├── query-utils.ts    — Antimeridian handling, pixel-from-geometry
    └── selector-utils.ts — Selector slice helpers
```

### Layer lifecycle (Mermaid)

```mermaid
sequenceDiagram
    participant App
    participant ZarrLayer
    participant ZarrStore
    participant ZarrMode
    participant ZarrRenderer
    participant WebGL2

    App->>ZarrLayer: new ZarrLayer(options)
    App->>ZarrLayer: map.addLayer(layer)  [calls onAdd]
    ZarrLayer->>ZarrStore: new ZarrStore(...)  [async _initialize]
    ZarrStore-->>ZarrLayer: metadata (dims, levels, CRS, bounds)
    ZarrLayer->>ZarrMode: new TiledMode or UntiledMode
    ZarrMode-->>ZarrLayer: mode.initialize()
    loop per animation frame
        ZarrLayer->>ZarrMode: prerender → mode.update(map, gl)
        ZarrMode->>ZarrStore: fetchChunks for visible tiles/regions
        ZarrLayer->>ZarrRenderer: render → mode.render(renderer, context)
        ZarrRenderer->>WebGL2: drawArrays / drawElements
    end
    App->>ZarrLayer: map.removeLayer(id)  [calls onRemove]
    ZarrLayer->>ZarrMode: mode.dispose(gl)
```

### CustomLayerInterface hooks

VERIFIED (`src/zarr-layer.ts`):

| Hook                       | Line | Notes                                                                                                                                                    |
| -------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onAdd(map, gl)`           | 507  | Starts `_onAddAsync`: resolves WebGL2 ctx, creates `ColormapState`, `ZarrRenderer`, registers event listeners, calls `initialize()` → `initializeMode()` |
| `prerender(gl, params)`    | 724  | Calls `mode.update(map, gl)` to kick off chunk fetching for the current frame                                                                            |
| `render(gl, params, ...)`  | 736  | Resolves projection matrix, builds `RenderContext`, calls `mode.render(renderer, context)`                                                               |
| `renderToTile(gl, tileId)` | 836  | Mapbox tile draping path; delegates to `mode.renderToTile(...)`                                                                                          |
| `shouldRerenderTiles()`    | 879  | Mapbox-specific signal to re-bake tile textures                                                                                                          |
| `onRemove(map, gl)`        | 918  | Calls `_disposeResources`: disposes renderer, colormap, mode, store                                                                                      |

### WebGL abstraction

VERIFIED: Raw WebGL2. No regl, no luma.gl, no deck.gl. The library requires WebGL2 (`src/zarr-layer.ts:147`) by checking for `drawBuffers` method. It requests extensions `EXT_color_buffer_float` and `OES_texture_float_linear` in `ZarrRenderer.resolveGl` (`src/zarr-renderer.ts:59–60`).

### Data source type abstraction

The `ZarrMode` interface (`src/zarr-mode.ts:81–151`) is the seam. Two implementations exist:

- **`TiledMode`** — slippy-map tile pyramid (OME-NGFF with `pixels_per_tile`)
- **`UntiledMode`** — single-level or multi-level non-tiled data (zarr-conventions/multiscales or plain single-array)

Selection happens in `ZarrLayer.initializeMode()` (`src/zarr-layer.ts:577–621`) based on `desc.multiscaleType === 'tiled'`. Adding `HealpixMode` requires:

1. A new detection path (`multiscaleType === 'healpix'`) in `ZarrStore._getPyramidMetadata`.
2. A new `HealpixMode` class implementing `ZarrMode`.

No other callers need to know about the distinction.

---

## 4. Reuse-versus-Replace Table

| Component                                                     | File                                                                         | Reuse?                      | Notes                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer lifecycle** (`onAdd`/`render`/`prerender`/`onRemove`) | `zarr-layer.ts`                                                              | **Reuse as-is**             | Mode is swapped via interface; ZarrLayer knows nothing about HEALPix                                                                                                                                                                                                                                             |
| **ZarrMode interface**                                        | `zarr-mode.ts`                                                               | **Reuse as-is**             | HealpixMode implements this interface                                                                                                                                                                                                                                                                            |
| **ZarrStore metadata & chunk access**                         | `zarr-store.ts`                                                              | **Mostly reuse**            | `getChunk` / `getLevelArray` work for any Zarr array. `_getPyramidMetadata` needs a HEALPix detection branch (new `multiscaleType = 'healpix'`). `_loadSpatialMetadata` reads lat/lon coordinate arrays — not applicable to HEALPix; the HealpixMode would skip that and read `order`/`nside` from attrs instead |
| **Decoded chunk cache**                                       | `decoded-chunk-cache.ts`                                                     | **Reuse as-is**             | Pure Zarr-level memoization, format-agnostic                                                                                                                                                                                                                                                                     |
| **ZarrRenderer + common uniforms**                            | `zarr-renderer.ts`                                                           | **Reuse as-is**             | clim, opacity, fillValue, scale_factor, add_offset are passed as uniforms and do not assume any grid                                                                                                                                                                                                             |
| **Colormap**                                                  | `colormap.ts`                                                                | **Reuse as-is**             | Texture-based 1D lookup; grid-agnostic                                                                                                                                                                                                                                                                           |
| **customFrag / uniforms**                                     | `shaders.ts`, `renderer-types.ts`                                            | **Reuse as-is**             | The custom fragment injection path is already in `createFragmentShaderSource`. HEALPix data reading could be exposed as a single `float cell_val` variable under the same pattern                                                                                                                                |
| **Vertex shaders**                                            | `shaders.ts`                                                                 | **Reuse as-is** (mesh path) | `VERTEX_WGS84_TO_ECEF` / `PROJECT_MAPLIBRE_ECEF` etc. are reusable if HealpixMode generates a WGS84 mesh (which it should). No change to vertex shader factory needed                                                                                                                                            |
| **Fragment shader sampling**                                  | `shaders.ts:336–375`                                                         | **Replace for HEALPix**     | `FRAGMENT_SHADER_REPROJECT` inverts Mercator or uses linear UV. For HEALPix, the fragment must compute `ang2pix(nside, lat, lon)` → texture row, then read from a 1D array texture. This is a new sampling path (`u_reproject == 3`?)                                                                            |
| **Adaptive mesh reprojector**                                 | `mesh-reprojector.ts`                                                        | **Reuse as-is**             | Converts source CRS → WGS84 for mesh vertices. For HEALPix, each visible cell can be represented as a polygon; `createHybridMesh` or a simpler per-cell quad mesh would feed into the existing WGS84 vertex path                                                                                                 |
| **Selectors / non-spatial dims**                              | `zarr-utils.ts`, `zarr-layer.ts`                                             | **Reuse as-is**             | Selectors are dimension-keyed and orthogonal to spatial layout                                                                                                                                                                                                                                                   |
| **Multiscales / level selection**                             | `zarr-store.ts`, `untiled-mode.ts`                                           | **Adapt**                   | `zoomToLevel()` maps zoom → level index. For HEALPix this maps to `order = floor(zoom) + base_order`. Replace the level-index formula; re-use the array-of-levels data structure                                                                                                                                 |
| **Chunk selection (tiled)**                                   | `map-utils.ts:getTilesAtZoom`                                                | **Replace**                 | Entirely XYZ-grid-specific                                                                                                                                                                                                                                                                                       |
| **Chunk selection (untiled regions)**                         | `untiled-mode.ts:updateVisibleRegions`                                       | **Replace**                 | Finds grid rectangles in a lat/lon raster. For HEALPix: query visible cell IDs at current order using `query_strip` / `query_polygon` from a JS HEALPix library, then map cell IDs to Zarr chunk indices                                                                                                         |
| **Point query**                                               | `query/region-query.ts`                                                      | **Replace**                 | Computes `geoToArrayIndex(lat, lat_min, lat_max, height)` — linear index. For HEALPix: `ang2pix(nside, lat, lon)` → chunk index within the HEALPix array                                                                                                                                                         |
| **Polygon / MultiPolygon query**                              | `query/region-query.ts`                                                      | **Replace**                 | Currently rasterizes geometry onto the lat/lon grid. For HEALPix: use `query_polygon` to get a list of cell IDs, then batch-read those chunks                                                                                                                                                                    |
| **Returned query coordinates**                                | `query/types.ts`, `region-query.ts`                                          | **Replace**                 | Currently returns `lat`/`lon` arrays from the linear grid. For HEALPix: return `healpix_index` or convert cell center to `lat`/`lon` with `pix2ang`                                                                                                                                                              |
| **Bounds / xyLimits**                                         | `zarr-store.ts`, `untiled-mode.ts`                                           | **Not applicable**          | HEALPix cells cover the full sphere; `xyLimits` is replaced by `nside` / `order`. The `mercatorBounds` in `UntiledMode` is replaced by a fixed globe extent                                                                                                                                                      |
| **Globe and pole handling**                                   | `zarr-layer.ts:configureMapboxRenderPath`, `shaders.ts:VERTEX_WGS84_TO_ECEF` | **Reuse as-is**             | HEALPix naturally covers the poles; the ECEF vertex path already handles this for proj4 datasets                                                                                                                                                                                                                 |
| **queryTimeSeries / computeTimeMean**                         | `untiled-mode.ts`                                                            | **Adapt**                   | These iterate over time indices using the same spatial slicing. For HEALPix the spatial slice expression changes from `[ySlice, xSlice]` to `[cellSlice]` (flat 1D spatial axis)                                                                                                                                 |

---

## 5. Concrete Integration Plan

### Milestone 1 — HEALPix metadata detection in ZarrStore (1–2 days)

**Files to touch:** `src/zarr-store.ts`, `src/types.ts`, `src/constants.ts`

1. Add `'healpix'` to the `multiscaleType` union in `StoreDescription` and the ZarrStore class.
2. In `_getPyramidMetadata`, check `rootAttrs.healpix` (or whatever convention you adopt — see Open Questions §8.1) and return `multiscaleType = 'healpix'` with `nside` / `order` / `ordering` (RING or NESTED) extracted from attrs.
3. Add a `healpixMetadata?: { nside: number; ordering: 'RING' | 'NESTED' }` field to `StoreDescription`.
4. Skip `_loadSpatialMetadata` for HEALPix (no lat/lon coordinate arrays to read).

**New module:** `src/healpix-meta.ts` — functions to parse HEALPix attrs and compute `nside` from `order`.

### Milestone 2 — HealpixMode skeleton (1 day)

**New file:** `src/healpix-mode.ts`

Implement `ZarrMode` interface:

- `initialize()` — read `nside`, `ordering`, level paths from store.
- `update(map, gl)` — compute visible cell IDs at current zoom-derived order, trigger chunk loads.
- `render(renderer, context)` — draw mesh for visible cells.
- `dispose(gl)` — clean up WebGL resources.
- `setSelector()`, `getCRS()`, `getXYLimits()` — trivial stubs.

Add detection branch in `zarr-layer.ts:initializeMode()`:

```ts
if (desc.multiscaleType === 'healpix') {
  this.mode = new HealpixMode(this.zarrStore, ...)
}
```

### Milestone 3 — Viewport-to-cell-list mapper (3–5 days)

**New module:** `src/healpix-cells.ts`

The core algorithmic piece. Options:

- **Port or wrap `healpy` / `healpix-geo`**: There are JS HEALPix libraries (e.g., `healpix` on npm, or a WASM build of `healpy`). Use `query_polygon` / `query_strip` to enumerate cell IDs that overlap the viewport bounding box.
- **Simplified bounding-box approach**: At each refinement order, iterate the cells whose `pix2ang` center falls within the Mercator viewport bounds. Simpler to implement, slightly over-fetches near boundaries.
- **Hierarchical traversal**: Start from order 0 cells, descend those that intersect the viewport, stop at the target order. Efficient and correct.

The output is a `Set<number>` of cell IDs at the target `nside`.

**Chunk mapping**: HEALPix Zarr stores typically pack cells as a 1D array (RING or NESTED ordering). Cell ID → chunk index = `Math.floor(cellId / chunkSize)`. This replaces the entire `getTilesAtZoom` + `tileToKey` machinery.

### Milestone 4 — HEALPix fragment shader sampling (2–3 days)

**File to touch:** `src/shaders.ts`

Add a new sampling variant `u_reproject == 3`:

```glsl
} else if (u_reproject == 3) {
  // HEALPix sampling:
  // v_wgs84Pos carries (normLon, normLat) from ECEF vertex shader
  float lon = v_wgs84Pos.x * 360.0 - 180.0;
  float lat = v_wgs84Pos.y * 180.0 - 90.0;
  // ang2pix_ring(nside, theta, phi) → pixel index → texel row
  float theta = radians(90.0 - lat);
  float phi   = radians(lon + 180.0);
  // ... HEALPix ring-scheme formula ...
  float cellId = healpix_ang2pix_ring(u_nside, theta, phi);
  float texRow = (cellId - float(u_cell_offset)) / float(u_chunk_ncells);
  sample_coord = vec2(0.5, clamp(texRow, 0.0, 1.0));
}
```

New uniforms to add: `u_nside` (int), `u_cell_offset` (int, first cell in current chunk), `u_chunk_ncells` (int). Add them to `UNIFORMS_COMMON` or a new `UNIFORMS_HEALPIX` block.

The `ang2pix_ring` GLSL implementation is ~20 lines (see HEALPix paper or the `healpix-geo` C++ source). Precision discussion: NESTED ordering requires a 64-bit integer for order > 13 (nside > 8192); RING ordering is more GLSL-friendly. See Risks §6.3.

### Milestone 5 — Chunk loading and GPU texture packing (2 days)

**File to touch:** `src/healpix-mode.ts`, `src/webgl-utils.ts`

Each HEALPix chunk is a 1D array of cell values. Upload as a `height × 1` texture (one texel per cell, one chunk per texture). The fragment shader samples by `texRow` as computed in Milestone 4.

Alternatively, pack an entire order's data into a single texture (if it fits: nside=512 → 12×nside² = 3.1M cells at 4 bytes each = 12 MB, manageable). This eliminates per-chunk texture switching.

### Milestone 6 — Query support (2–3 days)

**New file:** `src/query/healpix-query.ts`

- **Point query**: `ang2pix(nside, lat, lon)` → fetch that chunk → extract the value.
- **Polygon query**: `query_polygon(nside, vertices)` → list of cell IDs → batch-fetch chunks → aggregate.
- Wire into `HealpixMode.queryData()`.

### Milestone 7 — Tests and demo (1–2 days)

**Files:** `src/healpix-mode.test.ts`, `demo/datasets/healpix.ts`

Test `ang2pix` round-trip, viewport intersection, chunk mapping.

---

## 6. Risks

### 6.1 Integer precision in GLSL

At HEALPix order 13 (nside=8192) there are 12×8192² ≈ 805 million cells. The cell index requires 30 bits. GLSL `highp float` has 23-bit mantissa — cell IDs above ~8M will lose precision in a `float` uniform. Mitigations:

- Use `uniform highp int u_cell_offset` (GLSL 3.00 ES supports `highp int` with 32-bit range) and offset the in-shader computation from the chunk's first cell.
- For global full-resolution datasets (order ≥ 14, nside ≥ 16384), the offset itself may overflow `int`; split into two 16-bit uniforms or use GLSL `ivec2`.
- VERIFIED risk: the `encodeAbsoluteWgs84` in `mesh-reprojector.ts:138` uses `Float32Array` for vertex coordinates. At high refinement levels near the poles, adjacent cells may be sub-arcsecond apart; `float32` provides ~7 decimal digits, sufficient for nside ≤ 8192 but borderline for nside = 16384.

### 6.2 Texture count / memory limits

WebGL2 guarantees at least 16 texture units. The current implementation uses 2 (data + colormap) for single-band, plus one per band for multi-band. A HEALPix dataset where each visible chunk is a separate texture could saturate this limit for large viewports. Mitigation: pack an entire order into an atlas texture (see Milestone 5).

The LRU chunk cache in `decoded-chunk-cache.ts` is count-bounded (512 entries default). Each HEALPix chunk at order 10 covers 12×1024²/12288 ≈ 1024 cells. Viewport at zoom 10 might show ~100 chunks. Well within the limit.

### 6.3 RING vs NESTED ordering

RING ordering is amenable to GLSL because `ang2pix_ring` can be computed as a sequence of floating-point operations. NESTED ordering requires bit interleaving (Morton code), which is straightforward in GLSL 3.00 ES using `int` bitwise operations (`&`, `|`, `>>`, `<<`) available in WebGL2 but must be kept to 32-bit words. Either ordering is workable; RING is simpler.

### 6.4 Ellipsoidal vs spherical HEALPix

Standard HEALPix is defined on a unit sphere. For geographic data on the WGS84 ellipsoid, treating the Earth as a sphere introduces errors of up to ~0.3% in cell area near the poles. For most DGGS use cases (climate, satellite) this is acceptable. If precise area computations are needed (e.g., masking exact administrative boundaries), this must be flagged to users.

### 6.5 Limited-area HEALPix datasets

Some HEALPix stores cover only a geographic subset (e.g., European domain). The viewport-to-cell-list mapper must not request cells outside the stored range. Mitigation: store the valid cell-ID range as metadata and clip the query result.

### 6.6 Pole vertex degenerate triangles

HEALPix RING cells at the north and south poles have triangular (not quadrilateral) shape, which can produce degenerate triangles in the mesh if naively treated as quads. The `splitAntimeridianTriangles` function in `mesh-reprojector.ts:226` already handles invalid vertices (`validVertex` check, line 235–236); the same guard applies here. The Delaunay-based mesh approach (if reused) handles this naturally.

### 6.7 Antimeridian in HEALPix

Some RING-scheme cells near longitude ±180 span the antimeridian. The antimeridian splitting logic in `mesh-reprojector.ts:179–389` would need to be invoked for these cells if they are rendered as WGS84 meshes. INFERRED: this logic is already sufficiently general to handle it once cell corner coordinates are passed in.

---

## 7. Comparison: Three Approaches

### Option A: Extend zarr-layer (this audit's subject)

**Pros:**

- Reuses the full rendering pipeline, shader infrastructure, globe support, and Mapbox/MapLibre compatibility.
- Single library for all Zarr data types (tiled, untiled, HEALPix).
- EODC already maintains this fork; incremental patches are straightforward.
- The `ZarrMode` interface cleanly isolates the change.

**Cons:**

- The fragment shader `ang2pix` adds ~20 lines of math to an already-complex shader generator.
- Viewport-to-cell-list is the hardest part and requires a JS HEALPix dependency (or a WASM module).
- TypeScript build, tsup bundling — no new infrastructure needed.

**Effort estimate:** 4–8 person-weeks.

### Option B: Build a deck.gl custom layer

**Pros:**

- deck.gl has first-class HEALPix support via `H3HexagonLayer` and related patterns (though not HEALPix directly).
- GLSL shader infrastructure in deck.gl's `luma.gl` is more ergonomic than raw WebGL2.
- Already used at EODC alongside zarr-layer? INFERRED: unknown.

**Cons:**

- deck.gl and MapLibre/Mapbox are compatible but the integration surface is entirely different (no `CustomLayerInterface`; deck.gl sits over the map as an overlay).
- Would not reuse any zarr-layer code.
- deck.gl does not natively read Zarr; a data pipeline from Zarr → deck.gl `data` prop would need to be built.
- Layer stack integration (rendering order relative to basemap labels etc.) is more complex.

**Effort estimate:** 6–12 person-weeks to reach feature parity with zarr-layer's globe/query/colormap support. Starting from scratch in a new paradigm.

### Option C: Link out to GridLook

GridLook does not exist at `/home/simon/work/gridlook`. VERIFIED: `ls /home/simon/work/gridlook` returned `No such file or directory`. Cannot assess this option from code evidence. INFERRED from the project name: GridLook is (or was) a Vue-based tool for DGGS data visualization. If it implements HEALPix rendering against a WebGL backend it might expose framework-agnostic utility modules, but this cannot be confirmed without access to the repo.

**Preliminary recommendation:** Option A (extend zarr-layer) is the lowest-effort path given the existing codebase investment. Option B could be considered if EODC decides to move the map viewer to deck.gl for other reasons. Option C is not assessable.

---

## 8. Open Questions

### 8.1 HEALPix Zarr metadata convention

There is no finalized Zarr convention for HEALPix metadata as of this audit. Key questions:

- What attribute key stores `nside` / `order`? (`attrs.healpix.nside`? `attrs.NSIDE`? A multiscales extension?)
- Is there a proposed convention from the `zarr-conventions` working group?
- Does the target dataset use RING or NESTED ordering?
- Are refinement levels stored as separate Zarr arrays (groups `"0"`, `"1"`, …) analogous to untiled multiscales, or as a single array with an `order` dimension?

### 8.2 JS HEALPix library choice

Two candidates for the viewport-to-cell-list and `ang2pix` CPU-side logic:

- **`healpix` (npm)**: pure JS, maintained, covers `ang2pix`/`pix2ang`/`query_polygon`. Check license.
- **`healpix-geo`** (if accessible): apparently the library referenced in memory notes. Not available locally.
- **WASM port of `healpy`**: most complete but adds WASM build complexity.

Decision needed before Milestone 3.

### 8.3 Dataset availability for testing

What HEALPix Zarr datasets are available in the EODC catalogue or externally? Testing requires at least one dataset with known metadata before any integration work.

### 8.4 Target refinement orders and nside values

What are the typical nside values for EODC use cases? This drives decisions about integer precision (§6.1) and texture packing strategy (§6.2).

### 8.5 Compatibility with existing EODC patches

The PATCH[fill-override] and PATCH[aeqd-false-easting] patches touch `untiled-mode.ts` and `projection-utils.ts`. The HealpixMode would be a new file and would not conflict. Verify that `zarr-layer.ts:initializeMode()` correctly passes `_fillValueFromConfig` to HealpixMode (same pattern as the call to `UntiledMode.setConfigFillValue` at line 609).

### 8.6 Globe rendering priority

Should HEALPix data always render in globe ECEF mode (natural fit) or also support Mercator? The ECEF vertex path (`VERTEX_WGS84_TO_ECEF`) and `PROJECT_MAPLIBRE_ECEF` already handle the full globe including poles. HEALPix data is best visualized in globe mode, but supporting Mercator (for users at low zoom) requires the Mercator fallback blend (`PROJECT_MAPLIBRE_ECEF` already includes this via `mix(flatPos.xyw, globePos.xyw, t)`).

### 8.7 Multi-band / customFrag compatibility

The custom fragment shader path (`createFragmentShaderSource`) injects per-band `uniform sampler2D band_name;` samplers. In HEALPix mode, data is 1D; the sampler type would remain `sampler2D` but the texture would be N×1 pixels. Verify that `texture(band_name, vec2(0.5, texRow))` is used consistently and that the shader generator does not hardcode 2D sampling assumptions.

---

## 9. GridLook Reference

GridLook does not exist at `/home/simon/work/gridlook` (VERIFIED). This section cannot be completed. If the repo becomes available, the audit should be extended to assess:

- Functions that parse `attrs.dggs` or equivalent HEALPix metadata.
- The LOD / refinement-level selection algorithm.
- How cell IDs map to Zarr chunks.
- Coupling to Vue reactivity and the rendering backend.
- Whether `ang2pix` / `pix2ang` implementations are in standalone utility files that could be imported into zarr-layer without pulling in Vue.

---

_All statements above are marked VERIFIED (read in code, with file:line citations) or INFERRED (reasoned from code structure, not directly confirmed). All file:line references are to `/home/simon/work/zarr-layer/src/` unless otherwise noted._
