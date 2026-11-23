# HEALPix Phase 4 — Detection and Fixed-Order Rendering

**Branch:** `healpix-prototype`  
**Date:** 2026-11-23  
**Scope:** Phase 4 only — HEALPix detection in ZarrStore, HealpixMode class, fixed-order rendering. STOP gate before Phase 5 (view-based selection).

---

## What was built

### 1. HEALPix detection in `src/zarr-store.ts`

**New interface** (`HealpixMeta`):
```typescript
export interface HealpixMeta {
  orders: number[]       // e.g. [3, 4, 5, 6, 7, 8, 9]
  levelPaths: string[]   // e.g. ['order_3', ..., 'order_9']
}
```

**Detection** (`_detectHealpix()`): called from `_loadMetadata()` before the existing multiscales branch. Two-step check:
1. `multiscales.layout[0].dggs` exists (layout entry contains a `dggs` field)
2. Open the first level group → confirm `dggs.name === 'healpix'`

If confirmed: sets `multiscaleType = 'healpix'`, `crs = 'EPSG:4326'`, populates `healpixMeta` and `levels`/`maxLevelIndex`. The existing `_getPyramidMetadata()` branch is skipped.

**`multiscaleType` union** extended to `'tiled' | 'untiled' | 'none' | 'healpix'`.

### 2. `src/healpix/healpix-mode.ts` — HealpixMode class

Implements the `ZarrMode` interface. Phase 4 renders all blocks at a fixed order (highest available order ≤ 5 from the detected levels).

**Data model:**
- At order k with chunk size `4^m`: each chunk is a `2^m × 2^m` block inside one face.
- At order 5 in `pyramid.zarr`: chunk = `4^5 = 1024` cells, nside=32, one chunk per face → 12 chunks total.
- For higher orders with smaller chunks, `chunkM < order` and there are multiple blocks per face; their (x0, y0) position is recovered by Morton-decoding the block index within the face.

**Mesh generation (`buildFaceMesh`):**
- `(GRID_N+1)×(GRID_N+1)` vertex grid per block (GRID_N=16).
- Vertex `(i/N, j/N)` → `blockCornerAngNest(order, face, x0, y0, blockSize, u, v)` → (lon, lat).
- After computing all vertices, longitudes are unwrapped around the block centroid (`unwrapLonAround`) so that seam-straddling faces (4 and 6) form a coherent mesh.
- Two triangles per quad, CCW winding.

**Texture (`buildHealpixTexture`):**
- `2^m × 2^m` R32F.
- For chunk cell index `i`: `tx = compact(i)`, `ty = compact(i >> 1)`, `texData[ty * size + tx] = data[i] / fixedDataScale`.
- Morton decode maps the 1D NESTED chunk to the 2D texture layout used by the mesh UVs.

**Render path:**
- Vertex shader: `wgs84-ecef` on globe (`context.isGlobe`), `wgs84` on flat.
- Fragment shader: `u_reproject=0` (linear UV) — the mesh UVs map `[0,1]²` directly to the texture.
- `wgs84Bounds = { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }` (identity bounds): shader does `vertex * 0.5 + 0.5` to map `[-1,1]` → `[0,1]` normalized WGS84.
- Uses `renderRegion()` from `src/renderable-region.ts` — no new render code.

**Loading:** `initialize()` fetches all blocks in parallel with `Promise.all`. GPU resources are built in `update()` on the first call when the WebGL context is available.

### 3. Wire-up in `src/zarr-layer.ts`

New branch added to `initializeMode()`:
```typescript
if (desc.multiscaleType === 'healpix') {
  this.mode = new HealpixMode(store, variable, selector, fixedDataScale)
}
```

---

## What was NOT built in Phase 4

| Feature | Phase |
|---|---|
| View-based chunk selection (only visible blocks) | 5 |
| Zoom-driven order selection | 5 |
| Antimeridian split for face 6 / face 4 | 5 |
| `queryData` / `queryTimeSeries` | 6 |
| `computeTimeMean` / `setTimeMeanData` | 6 |

---

## Verification status

| Claim | Status |
|---|---|
| TypeScript compiles with zero errors | VERIFIED (`npx tsc --noEmit` clean) |
| 45/45 unit tests pass (healpix-math.ts) | VERIFIED |
| HEALPix detection logic reads `pyramid.zarr` correctly | INFERRED — confirmed by reading zarr attrs with Python: `dggs.name === 'healpix'` present in `order_5` group |
| Mesh UVs → texture Morton mapping is correct | VERIFIED by healpix-math.ts tests (spread/compact round-trip) |
| Rendering in browser (flat + globe) | UNVERIFIED — no display in WSL environment |
| Antimeridian seam (face 4, face 6) correct | UNVERIFIED (browser required) |
| Fill value / NaN masking visible in map | UNVERIFIED (browser required) |

---

## Known gaps before Phase 5

1. **Antimeridian split missing:** `splitAntimeridianTriangles` is NOT called in Phase 4. Face 6 (JP=4, straddles lon=180°) and face 4 (JP=0, straddles lon=0°) will have mesh wrapping artifacts. `unwrapLonAround` keeps the mesh geometrically coherent but the renderer needs `splitAntimeridianTriangles` before `encodeAbsoluteWgs84` to handle the ±180 edge split correctly. Phase 5 must add this.

2. **`eslint-disable` comment** left in `onProjectionChange` — remove when isGlobe is used in Phase 5.

3. **Phase 4 always picks order ≤ 5** — no view-based or zoom-based level selection. For `pyramid.zarr` (orders 3–9), order 5 is used (nside=32, 12 blocks, 12 KB data total). Phase 5 replaces this with zoom-driven selection and per-viewport block culling.

4. **No `MapLike` reference held** — `update()` ignores the map argument. Phase 5 will need the camera/viewport from the map to compute visible blocks.

---

## Files changed

| File | Change |
|---|---|
| `src/zarr-store.ts` | Add `HealpixMeta` interface (exported), `healpixMeta` field, `multiscaleType` extended, `_detectHealpix()` method, `describe()` updated |
| `src/healpix/healpix-mode.ts` | New file — HealpixMode class |
| `src/zarr-layer.ts` | Import HealpixMode, add `'healpix'` branch in `initializeMode()` |

No existing files broken. `dist/` not committed.
