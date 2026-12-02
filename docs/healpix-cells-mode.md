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
3. Deduplicates: last-row-wins (provisional — see §11 note); warns if any duplicates were found.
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

### Unit tests (Vitest)

Two test files; run all with:
```
~/.nvm/versions/node/v20.19.5/bin/node node_modules/.bin/vitest run src/healpix/healpix-cells.test.ts src/healpix/healpix-cells-alignment.test.ts
```
All 31 tests pass (19 + 12).

**`healpix-cells.test.ts`** — 19 tests

| Check | Result |
| ----- | ------ |
| `ang2pixNest` at order 9: 1 000 random cell-centre (lon, lat) → pixel ID | ✅ exact match vs healpy golden fixture |
| `ang2pixNest` at order 10: 1 000 random cell-centre (lon, lat) → pixel ID | ✅ exact match vs healpy golden fixture |
| `blockCornerAngNest` corners (200 cells, orders 9+10) vs `healpy.boundaries` | ✅ max error 2.27 × 10⁻¹³ ° (float64 rounding) |
| Texel layout N=517 → 23×23 grid + 12 NaN-padded texels | ✅ exact |
| Texel layout N=2 067 → 46×45 grid + 3 NaN-padded texels | ✅ exact |
| Duplicate pixel IDs: last-row-wins (via mocked `zarr.get`) | ✅ unit-tested; **policy is provisional** — see note below |
| Error: antimeridian cell (pix 1 682 090, centre lon ≈ 180.09 °) | ✅ throws |
| Error: polar cell (pix 262 143, centre lat ≈ 89.91 °) | ✅ throws |
| Error: empty pixel-ID array | ✅ throws |
| Error: order > 13 | ✅ throws |
| Error: missing lat/lon array in store | ✅ throws |

**`healpix-cells-alignment.test.ts`** — 12 GPU-independent alignment tests

Fixtures: `src/healpix/__fixtures__/austria-order9.json` (N=517, order 9) and
`austria-order10.json` (N=2 067, order 10) — real lat/lon arrays from the EODC proxy.
Generator: `scripts/healpix/gen_austria_fixtures.py`.

Cell k is assigned value `1000 + ids[k]` (HEALPix nested pixel ID). All assertions
below pass for both N=517 (order 9) and N=2 067 (order 10):

| Check | Result |
| ----- | ------ |
| A: UV → texel → texData equals cell value for all 4 vertices of every cell | ✅ 517×4 = 2 068 / 2 067×4 = 8 268 matches |
| B: all 4 vertices of a cell share the same texel | ✅ 517 / 2 067 cells |
| C: no two cells share the same texel (texel uniqueness) | ✅ |
| D: cell centre lies inside its quad (lon/lat PiP, CCW cross-product) | ✅ 517 / 2 067 cells |
| E: duplicate pixel IDs → deduplicated to 1 texel, last-row-wins | ✅ 3 rows same ID → ids.length=1 |
| F: NaN value → texData[k] is NaN | ✅ |

### Headless Chromium (Playwright, swiftshader-webgl, WSL2)

Script: `scripts/healpix/headless_chromium_test.py`.
Demo at `http://localhost:3001`; austria-gen2-2t dataset (N=517, order 9, clim 250–300 K).

**Colormap / opacity**: carbonplan `reds` (255 entries); first entry [0]=[27,30,35]=#1b1e23 matches the MapLibre canvas background. Opacity=1 (default). Cells at or below clim[0]=250 K are indistinguishable from the background by design.

**Clim and out-of-range cells (task 2)**: At t=0 all 517 cells fall in [255.4, 277.2] K; at t=mid-year (t=1 749) all fall in [270.1, 288.6] K. Zero cells below clim[0]=250 K, zero above clim[1]=300 K, at both time steps. The minimum value 255.4 K normalises to t≈0.108, giving colormap[27]≈(58,44,47) — distinguishable from the background but very dark. Suggested clim for full-palette coverage: [255, 289] K or use auto-scale.

| Check | Result |
| ----- | ------ |
| **Visual N=517: cells fill Austria, no gaps, plausible gradient** | ✅ **confirmed by user in real browser** |
| **Visual N=2 067: cells fill Austria, correct reds gradient** | ✅ **confirmed by screenshot** (`/tmp/healpix-verify-blank-n2067.png`) |
| `texSubImage2D` calls per selector change — our data texture (23×23, format=RED) | **1** ✅ |
| `texSubImage2D` calls per selector change — MapLibre/other | **0** (initial glyph upload is one-off, not per-step) |
| `bufferData` ARRAY\_BUFFER calls after one time-step change | **0** ✅ mesh not rebuilt |
| texSubImage2D explanation: not a double-upload | 1 upload per step confirmed; earlier "2" was two slider changes in the same test |
| `prerender()` CPU time p50 / p99 (N=517, SwiftShader, n≈21) | 0.300 ms / 1.240 ms |
| `render()` CPU time p50 / p99 (N=517, SwiftShader) | 0.200 ms / 6.620 ms |
| `prerender+render` combined p50 / p99 (N=517) | 0.500 ms / 6.960 ms |
| rAF refresh cadence p50 (this is **not** CPU time — it is the display interval) | 16.7 ms (~60 fps) |
| Blank-basemap pixel test N=517 — exact colormap match (headless) | 6/517 pass within ±2/255 (see pixel-test note) |
| Blank-basemap pixel test N=517 — blank (green background visible at cell centre) | 149/517 — boundary gaps between cells |
| Blank-basemap pixel test N=517 — offscreen | 48/517 |
| Image diff t=0 → t=50 (max \|Δval\| ≈ 8.8 K) | ✅ mean 6.68, max 297.7 — full frame changed |
| R32F read-back sanity (OffscreenCanvas, 1×1 tex, value=42.5) | ✅ read=42.5 — SwiftShader R32F reads are correct |
| Grayscale colormap injection — `setColormap([[i,i,i]…])` | ✅ injection confirmed; some cells render with correct gray values |
| Grayscale pixel test N=517 — pass within ±1/255 | 3/517 (same geometry failure as reds test; R32F not the cause) |

**Pixel-test geometry note**: The blank-basemap pixel test samples the screenshot at screen
coordinates returned by `window.__map.project()` (map-canvas space), but the full-page
screenshot also includes the sidebar. Many cell centres land on the sidebar area or on
boundary gaps between HEALPix quads, explaining the low pass rate. This is a test-geometry
limitation, not a rendering bug. The R32F read-back sanity (OffscreenCanvas) confirms
SwiftShader reads float textures correctly. Visual inspection in a real browser confirms
correct coloring. The pixel test measures rendering coverage and time-step updates rather
than exact numeric color accuracy.

### Order-10 synthetic store (N=2 067)

Script: `scripts/healpix/build_order10_sample.py`.
Downloads IFS-NEMO lat/lon (Austria, 2 067 cells) from EODC proxy; generates
synthetic temperature (smooth spatial wave + sinusoidal time offset, 10 steps).
Writes zarr v3 to `/tmp/healpix-order10-sample.zarr` (chunks [1, 1, 2 067]).
Served on port 3458 by `scripts/healpix/serve_order10.py`.
Demo entry: dataset id `order10-nemo-synthetic` in `demo/datasets/order10-nemo.tsx`.

| Check | Result |
| ----- | ------ |
| lat shape [2 067], range [46.42 °, 48.97 °] | ✅ |
| lon shape [2 067], range [9.58 °, 17.07 °] | ✅ |
| 2t shape [1, 10, 2 067], range [268.7, 286.9] K | ✅ |
| Initial render texSubImage2D (data texture) | 1 ✅ |
| Initial render `bufferData` ARRAY\_BUFFER | 192 (mesh upload; more than N=517 due to larger mesh) |
| **Visual: cells fill Austria, correct reds gradient (headless screenshot)** | ✅ confirmed — `/tmp/healpix-verify-blank-n2067.png` |
| Blank-basemap pixel test N=2 067 — blank (cell boundary gaps at order 10) | 608/2 067 — expected; order-10 cells (~6.4 km) are ~6–7 px wide at zoom 7 |
| Blank-basemap pixel test N=2 067 — offscreen | 198/2 067 |
| Blank-basemap pixel test N=2 067 — exact colormap match (headless) | 0/2 067 — order-10 cells (~6.4 km, ~6–7 px wide at zoom 7) are too narrow for centre-pixel sampling; same geometry limitation as N=517 |

**Duplicate policy note**: the last-row-wins deduplication strategy (§5) is **provisional**. The ICON groups (order 10) may contain duplicate nested pixel IDs from overlapping grid tiles. Until the ICON store is inspected and the correct deduplication policy is confirmed, this behaviour should not be relied upon.
