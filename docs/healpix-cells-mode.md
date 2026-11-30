# HealpixCellsMode — design and implementation notes

## 1. Purpose

HealpixCellsMode renders sparse regional HEALPix subsets whose cells are stored
as explicit lat/lon coordinate arrays, not as a contiguous cell dimension. The
primary target is the DestinE ClimateDT Austria stores (DestinE gen2 and the
8-group "Austria" store), documented in `docs/healpix-store-inspection.md`.

**Why a new mode instead of extending HealpixMode?**

HealpixMode requires a contiguous cell dimension of size 12×nside². The Austria
stores have a `points` / `pointid` dimension whose size is the number of stored
points (517–2 079) and whose values are not HEALPix nested IDs. HealpixMode
would fail at initialization with a "cannot find cell dimension" error. See
§3.e of `healpix-store-inspection.md` for the full rejection reason list.

## 2. Data model

Each Austria group stores:

```
latitude[N]        float64   HEALPix cell-centre latitudes
longitude[N]       float64   HEALPix cell-centre longitudes
<variable>[..., N] float64   data values, last dim = points
```

No metadata indicates the HEALPix order. VERIFIED: all points are exact
HEALPix NESTED cell centres (spherical, not authalic; max residual < 10⁻¹¹
cell widths). See `docs/healpix-point-cells.md` for the full verification.

HEALPix orders by group family:

- IFS-FESOM groups, gen2 stores: **order 9** (nside=512, ~12.7 km)
- ICON groups, IFS-NEMO groups: **order 10** (nside=1024, ~6.4 km)

## 3. Source files

| File                                | Role                                                          |
| ----------------------------------- | ------------------------------------------------------------- |
| `src/healpix/cell-sources.ts`       | `CellSource` interface + `PointCentresSource` + `detectOrder` |
| `src/healpix/healpix-cells-mode.ts` | `HealpixCellsMode` class (implements `ZarrMode`)              |
| `src/types.ts`                      | `ZarrLayerOptions.healpixCells` option                        |
| `src/zarr-layer.ts`                 | instantiates `HealpixCellsMode` when `healpixCells` is set    |

## 4. API

```ts
new ZarrLayer({
  source: '/objects-eodc/…/IFS_FESOM_story_nudging.zarr/hist',
  variable: '2t',
  clim: [250, 300],
  colormap: 'RdBu_r',
  zarrVersion: 3,
  healpixCells: {
    order: 9, // required: HEALPix refinement level
    latName: 'latitude', // optional, default 'latitude'
    lonName: 'longitude', // optional, default 'longitude'
    group: undefined, // optional prefix if variable is inside a subgroup
  },
  selector: {
    realization: { selected: 0, type: 'index' },
    time: { selected: 0, type: 'index' },
  },
})
```

`healpixCells` takes priority over auto-detected `multiscaleType`. The order
must be supplied by the caller because the stores have no grid metadata.

## 5. CellSource abstraction

`CellSource` (cell-sources.ts) decouples ID derivation from the mode:

```ts
interface CellSource {
  readonly order: number
  readonly ids: Uint32Array // unique cells in discovery order
  readValues(selector): Promise<Float32Array>
  dims(): DimInfo[] // selectable dims (not the point dim)
}
```

`PointCentresSource` implements this for lat/lon-centre stores:

1. Downloads lat/lon arrays from the zarr store.
2. Calls `ang2pixNest(order, lon, lat)` for each point to get a nested cell ID.
3. Deduplicates: last-row-wins; warns if any duplicates were found.
4. Resolves selectable dims from the data array's `dimensionNames` (all except
   the last dim, which is the point axis).

Future adapters that could implement `CellSource` without touching the mode:

- `DenseNestedSource`: reads a contiguous cell dimension with implicit IDs.
- `ExplicitIdsSource`: reads an explicit `cell_id` coordinate array.

## 6. Mesh construction

One diamond quad per unique cell, two CCW triangles:

```
vertex layout:   UV layout (all 4 verts share the same texel UV):
  2---3            (tx+0.5)/W  (ty+0.5)/H
  |\ |             where tx = k % texWidth
  | \|                   ty = k / texWidth
  0---1
```

Corner positions from `blockCornerAngNest(order, face, x0, y0, 1, u, v)`:

- face, x0, y0 derived from nested ID via `compact()` (Morton decode).
- Corners: (u,v) ∈ {(0,0), (1,0), (0,1), (1,1)}.
- Wrapped around cell centre via `unwrapLonAround` to keep quads coherent near
  lon=0° or any other reference meridian.

Positions are encoded via `encodeAbsoluteWgs84` (identity wgs84Bounds, no
antimeridian split). `positionSpace='wgs84-ecef'` in the RenderableRegion;
the render path switches to `'wgs84'` for flat maps (read from `context.isGlobe`
at render time, same pattern as HealpixMode).

**Limitations (errors thrown at mesh-build time):**

- Any vertex lon within 10° of ±180°: antimeridian-crossing cells not supported.
- Any vertex lat beyond ±88°: polar cells not supported.

These do not affect any Austria group (bounded in [9°, 17°] lon, [46°, 49°] lat).

## 7. Texture layout

R32F, one texel per unique cell, square layout padded with NaN:

```
texWidth  = ceil(sqrt(N))
texHeight = ceil(N / texWidth)
texel k   = cell k (discovery order, aligned with ids[])
```

`NEAREST` filtering: each cell's fragment samples exactly its own texel via the
per-vertex UV (all 4 vertices of a quad share the same UV centre). No
interpolation across cell boundaries. This is identical to HealpixMode's texture
layout (cells indexed row-major, NaN for fill).

## 8. Time-step updates

`setSelector` reads new values and sets `pendingTexData`. `update()` calls
`texSubImage2D` to overwrite the existing texture — no mesh rebuild, no new
allocations. This keeps time-step changes to a single small GPU upload.

Cancellation: `selectorVersion` counter increments on each `setSelector` call.
An in-flight read that finds a newer version on return discards its data.

## 9. What is shared with HealpixMode

| Component                                                        | Shared?                                  |
| ---------------------------------------------------------------- | ---------------------------------------- |
| `blockCornerAngNest`, `compact`, `ang2pixNest` (healpix-math.ts) | Yes                                      |
| `encodeAbsoluteWgs84`, `normalizeLon180` (mesh-reprojector.ts)   | Yes                                      |
| `renderRegion` + `RenderableRegion` (renderable-region.ts)       | Yes                                      |
| `applyCommonUniforms` / `getProgram` / `useProgram` pattern      | Yes                                      |
| R32F texture upload path (createTexture + texSubImage2D)         | Yes                                      |
| selectorVersion cancellation pattern                             | Yes                                      |
| `LoadingStateCallback` flow                                      | Yes                                      |
| Block iteration over 12×4^order cells                            | No (HealpixMode only)                    |
| Morton-decode `buildHealpixTexture`                              | No (cells are row-major here)            |
| `CellSource` / `PointCentresSource`                              | No (HealpixCellsMode only)               |
| `splitAntimeridianTriangles`                                     | No (skipped; antimeridian not supported) |

## 10. Demo datasets

`demo/datasets/austria-gen2.tsx` registers two datasets using HealpixCellsMode:

| ID                 | Variable      | Shape          | Clim       |
| ------------------ | ------------- | -------------- | ---------- |
| `austria-gen2-2t`  | `2t` (K)      | [1, 3499, 517] | [250, 300] |
| `austria-gen2-vsw` | `vsw` (m³/m³) | [5, 3499, 517] | [0, 0.6]   |

Source: `objects.eodc.eu` via `/objects-eodc` proxy (see `demo/next.config.js`).
One chunk per time step (0.17 MB for 2t, 0.96 MB for vsw per realization).
Center [13.5°E, 47.5°N], zoom 7, Austria extent.

## 11. Verification status

| Check                                                                 | Status  |
| --------------------------------------------------------------------- | ------- |
| Unit tests (ids, mesh corners, texel layout, duplicates, error cases) | PENDING |
| Headless Chromium: mesh outline vs healpy.boundaries                  | PENDING |
| Headless Chromium: colour at cell centre                              | PENDING |
| Headless Chromium: colours change without mesh rebuild                | PENDING |
| Frame time for N=517 and N=2067                                       | PENDING |
| Local rechunked sample for order-10 / 2067-cell test                  | PENDING |

The mesh-building and texture-layout logic is derived from verified HEALPix
math (`blockCornerAngNest`, `compact`) used in HealpixMode. Rendering path is
identical to HealpixMode which is visually verified in existing demo runs.
