# DestinE Climate DT Austria — store inspection for zarr-layer

Inspection date: 2026-11-30.
All findings are from live HTTP fetches; none require auth (public bucket).
Claims are marked VERIFIED (from downloaded data) or INFERRED.

---

## Stores inspected

| ID            | URL                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| **main**      | `https://objects.eodc.eu/68e13833a1624f43ba2cac01376a18af:destine-climate-dt/Austria/climate-dt-austria.zarr` |
| **snowDepth** | `.../Austria/IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0_snowDepth.zarr`                                                |
| **gen2-2t**   | `.../2t/zarr/IFS_FESOM_story_nudging.zarr/hist`                                                               |
| **gen2-vsw**  | `.../vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1`                                                            |

The main store contains 8 groups (see §3). The snowDepth store returns 404 for all
standard zarr paths — it is inaccessible and not analysed further (VERIFIED).

---

## 3.a. Is this HEALPix?

**Yes and no.** The stores are **sparse regional subsets of HEALPix grids**, not full
global HEALPix datasets. VERIFIED (see `docs/healpix-point-cells.md`).

What is true:

- Every stored lat/lon coordinate is **exactly a HEALPix NESTED cell centre**, to
  floating-point precision (maximum deviation < 10⁻¹⁰°). VERIFIED.
- IFS-FESOM groups and gen2 stores use **order 9** (nside=512, ~12.7 km); ICON and
  IFS-NEMO groups use **order 10** (nside=1 024, ~6.4 km). VERIFIED.
- The original HEALPix nested cell ID for each point can be recovered exactly with
  `ang2pixNest(order, lat, lon)`. VERIFIED.
- Cell-area sums for the IFS-NEMO and IFS-FESOM groups match Austria's 83 879 km²
  within 0.3–3 %. VERIFIED.

What is not true:

- The stores do NOT have a contiguous cell dimension (no `cell`/`ncells`/`ipix` axis).
- The `pointid`/`points` coordinate values are not HEALPix nested IDs: they are model
  mesh IDs (ICON), sequential 0…N−1 (IFS-NEMO, gen2), or corrupted indices (\_cont).
- No `dggs`, `grid_mapping_name`, `healpix_nside`, or `multiscales` metadata attributes
  exist. The HEALPix order must come from configuration, not auto-detection. VERIFIED.
- HealpixMode requires a full contiguous cell dimension with 12×nside² entries —
  it cannot load these stores unchanged.

**Note on zarr-stores.yml "HEALPix H512"**: the comment is correct about the native
IFS-FESOM land-surface grid (nside=512, order=9). The Austria extraction preserved the
HEALPix cell-centre coordinates as explicit float64 lat/lon arrays; it did not replace
them with derived values or re-index to sequential IDs.

**Native model grids** (INFERRED from model names and literature):

- IFS-NEMO: IFS T1279 spectral-Gaussian grid (~9 km)
- ICON: Icosahedral-hexagonal (ICO) mesh (~5 km), interpolated to HEALPix H1024
- IFS-FESOM: IFS atmosphere on spectral grid; FESOM2 ocean; land-surface on HEALPix H512

---

## 3.b. Grid type

Sparse regional subsets of HEALPix NESTED grids, stored as explicit lat/lon coordinate
arrays rather than as cell IDs. Per-group point counts (VERIFIED):

| Group                               | N points  | Lon range   | Lat range    | Model     |
| ----------------------------------- | --------- | ----------- | ------------ | --------- |
| `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0` | 2 067     | 9.58–17.07° | 46.42–48.97° | IFS-NEMO  |
| `IFS-NEMO_sfc_CMIP6_hist`           | 2 067     | —           | —            | IFS-NEMO  |
| `IFS-NEMO_sfc_HighResMIP_cont`      | 2 013     | —           | —            | IFS-NEMO  |
| `ICON_sfc_CMIP6_hist`               | 2 009     | 9.58–17.07° | 46.42–48.39° | ICON      |
| `ICON_sfc_ScenarioMIP_SSP3-7.0`     | 2 079     | —           | —            | ICON      |
| `IFS-FESOM_sfc_story-nudging_*`     | 516–2 063 | —           | —            | IFS-FESOM |
| gen2-2t hist                        | 517       | 9.55–17.02° | 46.47–48.92° | IFS-FESOM |
| gen2-vsw cont/1                     | 517       | 9.55–17.02° | 46.47–48.92° | IFS-FESOM |

The STAC bbox `[9.47, 46.34, 17.22, 49.04]` encompasses all observed point ranges. VERIFIED.

ICON pointid values range 0–1 813 with 2 009 entries (max < N), indicating these are
original ICON local mesh cell IDs, not renumbered. IFS-NEMO pointid is a permutation of
0–(N−1). Gen2 `points` is strictly sorted 0–516 (1 contiguous run). VERIFIED.

---

## 3.c. Sparse / limited-area; cell IDs

**All stores are limited-area extracts** (Austria only). They are not global
HEALPix grids. There is no mechanism to map a `pointid` value back to a 2-D HEALPix
position because the IDs are not HEALPix nested cell numbers.

ICON CMIP6 `pointid`: N=2009, min=0, max=1813, 607 contiguous runs — model mesh IDs, unsorted.
IFS-NEMO ScenarioMIP `pointid`: N=2067, min=0, max=2066, 552 contiguous runs — permuted 0-to-N.
Gen2 `points`: N=517, min=0, max=516, 1 run — strictly sequential 0-to-N.

No `pix2angNest` or bounding-box check applies; the lat/lon arrays are the authoritative
coordinates and they match the STAC bbox (VERIFIED).

---

## 3.d. Dimensions per variable

**main store** (all groups):

- `2t` (2 m temperature): `[t, pointid]`
- `tp` (total precipitation): `[t, pointid]`
- time (`t`) is hourly integer offset from a group-specific epoch (VERIFIED)

**gen2 stores**:

- `2t`: `[realization, time, points]`, shape `[1, 3499, 517]`
- `vsw` (volumetric soil water): `[realization, time, points]`, shape `[5, 3499, 517]`
- `realization` = 1 ensemble member for 2t, 5 for vsw
- `time` = daily offset in days since 2017-01-01T12:00:00 (VERIFIED)
- 3499 days ≈ 9.6 years (2017-01-01 to 2026-07)

**Time ranges** (VERIFIED):
| Group | Epoch | Steps | Step unit | Coverage |
|---|---|---|---|---|
| `ICON_sfc_CMIP6_hist` | 1991-03-01 | 252 792 | hours | ≈ 28.8 yr to 2020 |
| `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0` | 2020-01-01 | 175 320 | hours | ≈ 20 yr to 2040 |
| gen2 | 2017-01-01 | 3 499 | days | ≈ 9.6 yr to 2026 |

No vertical dimension. `levelist` in gen2 is an all-zero (2t) or all-one (vsw) per-point
scalar — a CF-convention level coordinate, not an extra dimension. VERIFIED.

---

## 3.e. Chunking and HealpixMode compatibility

**main store chunk layout**:
All time steps are stored in a single chunk along the time axis, with 100 points per
chunk along the point axis:

```
2t: shape [175 320, 2067]  chunks [175 320, 100]  → 21 chunks total
```

One compressed chunk spans ALL time steps for 100 points.
First chunk compressed sizes (VERIFIED):

- `ICON_sfc_CMIP6_hist/2t`: **57.5 MB** compressed
- `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0/2t`: **60.0 MB** compressed

Reading one time step across all points requires downloading all 21 chunks = **~1.3 GB**.
This chunking is designed for point time-series access, not map rendering.

**gen2 store chunk layout** (better):

```
2t:  shape [1, 3499, 517]  chunks [1, 100, 517] → 35 chunks  → 0.17 MB/chunk
vsw: shape [5, 3499, 517]  chunks [5, 100, 517] → 35 chunks  → 0.96 MB/chunk
```

For one time step: download 1 chunk (0.17 MB for 2t, 0.96 MB for vsw). Practical for
browser use if serving single time steps.

**Would HealpixMode accept any of these stores?**

**No.** HealpixMode.\_loadAndBuild (`healpix-mode.ts:295`) would fail with:

1. `HealpixMode: cannot find cell dimension in [t, pointid]. Expected a dimension of size 12*nside².`
   — no dimension named `cell`/`cells`/`ncells`/`cix`/`ipix`; dimension size 2067 ≠ 12×nside² for
   any integer nside. Same error for all 8 groups.

2. If cell dim were somehow found (it won't be): chunk size 100 is not a power of 4,
   so `HealpixMode: chunk size 100 is not a power of 4 (4^m)` would follow.

3. \_detectHealpix (`zarr-store.ts:869`) would not set `multiscaleType='healpix'` at all
   because no matching metadata pattern exists (no `dggs`, no CF CRS variable, no
   `multiscales.layout`). ZarrLayer would instantiate UntiledMode, which would then fail
   because the array has no lat/lon dimension it can use for a 2-D raster.

**None of these stores would render with the current HealpixMode unchanged.**

---

## 3.f. Metadata and codec details

| Property           | main store                | gen2 stores                                      |
| ------------------ | ------------------------- | ------------------------------------------------ |
| Zarr version       | 3                         | 3                                                |
| Consolidated       | yes (inline in zarr.json) | yes                                              |
| Compression        | zstd level 0, no checksum | zstd level 0, no checksum                        |
| Byte order         | little-endian             | little-endian                                    |
| dggs / multiscales | absent                    | absent                                           |
| Grid mapping       | absent                    | absent                                           |
| Root attrs         | empty `{}`                | ECMWF MARS dict (activity, class, experiment, …) |

gen2 root attributes (`activity`, `class`, `dataset`, `experiment`, `expver`, `generation`,
`levtype`, `model`, `realization`, `resolution`, `stream`, `type`, `number`, `step`, `date`)
are ECMWF MARS-convention discovery metadata, not zarr-layer readable format hints. VERIFIED.

zarrita 0.7 decodes these stores correctly: zarr v3, bytes+zstd codec, regular chunk grid,
default chunk key encoding with `/` separator — all supported. VERIFIED (gen2 chunk read
with zstandard decoder returned valid float64 values).

---

## 3.g. Variable metadata and value ranges

VERIFIED from consolidated zarr.json and one gen2 2t chunk:

| Variable     | units  | long_name | fill_value | \_FillValue attr                       | value range (sample) |
| ------------ | ------ | --------- | ---------- | -------------------------------------- | -------------------- |
| `2t` (main)  | —      | —         | NaN        | `AAAAAAAA+H8=` (NaN in base64 IEEE754) | — (chunk too large)  |
| `tp` (main)  | —      | —         | NaN        | NaN base64                             | —                    |
| `2t` (gen2)  | K      | 2t        | NaN        | NaN base64                             | 245.4–293.2 K        |
| `vsw` (gen2) | m³ m⁻³ | vsw       | NaN        | NaN base64                             | 0.09–0.68            |

No `scale_factor` or `add_offset` attributes — values are stored as raw float64. VERIFIED.
The `_FillValue` attribute is base64-encoded IEEE 754 NaN (consistent with zarr v3
convention for NaN fill values in JSON). VERIFIED.

---

## 3.h. Data volume

**main store, one time step, all points**:

- Reading any single time step requires 1 chunk per 100 points: ceil(2067/100) = 21 chunks
- Each chunk is 24–60 MB compressed (the entire time axis in one chunk)
- Total per time step: **~0.5–1.3 GB** compressed transfer. Not viable for map rendering.

**gen2 store, one time step, all points**:

- 517 points fit in one chunk (chunk_shape[2] = 517 = N_points)
- Exactly 1 chunk download per time step: **0.17 MB** (2t) or **0.96 MB** (vsw × 5 realizations)
- Total chunk requests to read all time steps: 35 chunks per realization. VERIFIED.

---

## 3.i. Hosting and proxy

**CORS**: The object store (`objects.eodc.eu`) returns NO `Access-Control-Allow-Origin`
header. Direct browser-side zarr reads would be blocked. The proxy at `/objects-eodc`
(both eodc-catalogue and zarr-explorer, `server/index.mjs`) is required. VERIFIED.

**Range requests**: Supported — server returns `Accept-Ranges: bytes` and responds with
HTTP 206 to range requests. VERIFIED.

**Proxy path with colon**: The bucket path contains a colon
(`68e13833a1624f43ba2cac01376a18af:destine-climate-dt`). `toProxyPath()` in
`src/utils/zarrProxy.ts` rewrites `https://objects.eodc.eu/` → `/objects-eodc/` and
leaves the rest of the path, including the colon, unchanged. The Express proxy middleware
forwards the full path as-is to `objects.eodc.eu`. Colons are valid in URL path segments
(RFC 3986 §3.3), so this should work. INFERRED from code reading; not tested end-to-end.

**zarr-stores.yml**: Both `eodc-catalogue` and `zarr-explorer` have commented-out entries
for `climatedt-austria` ("Unstructured grid — viewable in ZarrBrowser only") and
`climatedt-vsw` ("HEALPix H512 — needs HEALPix-aware renderer"). Neither is active.
VERIFIED.

---

## 4. What zarr-layer and the explorer must change

| #     | What                                                | Why needed                                                                                                                                                                                                                                                                  | Effort                     |
| ----- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **1** | **HealpixCellsMode**                                | A new rendering mode for sparse regional HEALPix subsets. Builds one quad per cell from `ang2pixNest` + `blockCornerAngNest`; uploads one R32F texel per cell; reuses the existing colormap/shader path. The HEALPix order and lat/lon array names come from configuration. | Medium                     |
| **2** | **`healpixCells` layer option in ZarrLayerOptions** | The stores have no metadata that marks them as HEALPix. The order must be supplied by the caller.                                                                                                                                                                           | Small                      |
| **3** | **Rechunked or cached tiles for main store**        | Main store time chunks are 24–60 MB each; reading a single time step downloads ~1 GB. Either the data must be rechunked (time-first, all points) or a tile cache must be built server-side. This is a data hosting issue, not a zarr-layer issue.                           | Large (data re-processing) |
| **4** | **Ensemble (realization) dimension selector**       | gen2-vsw has a `realization` axis (5 members). The selector needs to support picking a realization.                                                                                                                                                                         | Small–Medium               |
| **5** | **Group selector for multi-model store**            | The main store has 8 groups (IFS-NEMO/ICON × scenario).                                                                                                                                                                                                                     | Small (config)             |
| **6** | **CORS on objects.eodc.eu**                         | Without CORS headers, all in-browser reads must go through the EODC proxy. The proxy is already implemented; activate it in the Next.js rewrite config.                                                                                                                     | Trivial (config)           |

**Bottom line**: The Austria Climate DT stores are sparse regional subsets of HEALPix
grids. The HEALPix cell geometry can be recovered from the stored lat/lon coordinates
using `ang2pixNest`, so a new HealpixCellsMode can render them as HEALPix-shaped quads
with no data re-processing. The main store (order 10) requires rechunking before
time-step access is practical (§3 above).
