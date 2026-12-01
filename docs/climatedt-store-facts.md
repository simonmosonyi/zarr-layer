# DestinE Climate DT — store facts

Inspection date: 2026-12-01.
All numbers VERIFIED from live HTTP fetches unless marked INFERRED. No auth required (public bucket).
Full machine-readable output: `docs/climatedt-store-facts.json`.

---

## Corrections to v1 of this document

The following errors were present in the first version (same date) and are fixed throughout this file:

| # | Error | Correction |
|---|---|---|
| 1 | Chunk shapes were listed as the full array shapes (e.g. `[1, 3499, 517]`) | Actual chunk shapes are `[1, 100, 517]`, `[5, 100, 517]`, and `[100, 2067]` — 100-day chunks in the time axis. All per-step and full-pass costs have been recomputed. |
| 2 | Story-nudging time axis end stated as "2026-07-19" | Correct end date is **2026-07-31** (index 3498 = 3498 days after 2017-01-01). |
| 3 | SSP3-7.0 range stated as "2015–2100" | Actual extent is **2015-01-01 → 2049-12-31** (12 784 days, 35 years from STAC description; last index 12 783 from epoch 2015-01-01). Not independently verified — from STAC item description. |
| 4 | `2t` said to lack a realization dimension | The `2t` array has shape `[1, 3499, 517]` with an explicit `realization` coordinate of length 1. The dimension exists; it is not a singleton that can be ignored. zarr-layer must index it as `{selected: 0, type: 'index'}`. |
| 5 | Gen1 main store characterised as "24–60 MB per time step" | The 24–60 MB figure is the **compressed chunk size** for that store; each chunk spans the full time axis, so one chunk gives all time steps (not one). The store is still not map-ready because to read a single time step you must download and decompress the entire chunk. |
| 6 | Single `clim: [0.05, 0.65]` recommended for all VSW stores | The [0.05, 0.65] range clips story-nudging hist/1 (max 0.73), cont/1 (max 0.68), and Tplus2/1 (max 0.74). Per-store recommendations are given below, with the caveat that all samples are from the first 100 days (winter/spring) only — summer values may differ. |
| 7 | HEALPix table header said "(all scenarios)" for story-nudging | The order 9 verification was performed on hist/1 lat/lon only. That all scenarios and all soil levels share the same 517-point grid is INFERRED (same n_points, same order), not independently verified by comparing cell-ID sets. |

---

## STAC catalogue

| Collection | URL |
|---|---|
| `climatedt-vsw` | https://catalogue.services.eodc.eu/collections/climatedt-vsw |
| `climatedt-austria` | https://catalogue.services.eodc.eu/collections/climatedt-austria |

40 STAC assets across both collections.

### climatedt-vsw asset tree

| Item | Asset key | Store path (relative to bucket root) |
|---|---|---|
| IFS-FESOM-story-nudging | hist-1 | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/1 |
| IFS-FESOM-story-nudging | hist-2 | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/2 |
| IFS-FESOM-story-nudging | hist-3 | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/3 |
| IFS-FESOM-story-nudging | cont-1 | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1 |
| IFS-FESOM-story-nudging | cont-2 | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/2 |
| IFS-FESOM-story-nudging | cont-3 | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/3 |
| IFS-FESOM-story-nudging | Tplus2-1 | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/1 |
| IFS-FESOM-story-nudging | Tplus2-2 | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/2 |
| IFS-FESOM-story-nudging | Tplus2-3 | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/3 |
| IFS-NEMO | hist-1 | vsw/zarr/IFS-NEMO.zarr/hist/1 |
| IFS-NEMO | hist-2 | vsw/zarr/IFS-NEMO.zarr/hist/2 |
| IFS-NEMO | hist-3 | vsw/zarr/IFS-NEMO.zarr/hist/3 |
| IFS-NEMO | ssp3-1 | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/1 |
| IFS-NEMO | ssp3-2 | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/2 |
| IFS-NEMO | ssp3-3 | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/3 |
| IFS-FESOM | hist-1 | vsw/zarr/IFS-FESOM.zarr/hist/1 |
| IFS-FESOM | hist-2 | vsw/zarr/IFS-FESOM.zarr/hist/2 |
| IFS-FESOM | hist-3 | vsw/zarr/IFS-FESOM.zarr/hist/3 |
| IFS-FESOM | ssp3-1 | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/1 |
| IFS-FESOM | ssp3-2 | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/2 |
| IFS-FESOM | ssp3-3 | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/3 |
| ICON | hist-1 | vsw/zarr/ICON2.zarr/hist/1 |
| ICON | hist-2 | vsw/zarr/ICON2.zarr/hist/2 |
| ICON | hist-3 | vsw/zarr/ICON2.zarr/hist/3 |
| ICON | ssp3-1 | vsw/zarr/ICON2.zarr/SSP3-7.0/1 |
| ICON | ssp3-2 | vsw/zarr/ICON2.zarr/SSP3-7.0/2 |
| ICON | ssp3-3 | vsw/zarr/ICON2.zarr/SSP3-7.0/3 |

**Level** (1/2/3) = soil layer (depth level), not ensemble realization.

---

## Inspected stores

Only Gen2 IFS-FESOM-story-nudging and ScenarioMIP hist/1 stores are inspected here.
Gen1 Austria stores (IFS-NEMO/ICON main group, zarr v3) have per-chunk sizes of 24–60 MB
where each chunk spans the full time axis — to read any single time step the entire chunk
must be downloaded and decompressed. Not map-ready; excluded from this inspection.

### Array layouts

Chunk shapes confirmed from consolidated `zarr.json`. Time axis is chunked in 100-day blocks.

| Store ID | Variable shape | Chunk shape | n_points | realization dim | n_time |
|---|---|---|---|---|---|
| gen2-2t-hist | [1, 3499, 517] | **[1, 100, 517]** | 517 | 1 (always index 0) | 3499 |
| gen2-vsw-hist-1 | [5, 3499, 517] | **[5, 100, 517]** | 517 | 5 | 3499 |
| gen2-vsw-cont-1 | [5, 3499, 517] | **[5, 100, 517]** | 517 | 5 | 3499 |
| gen2-vsw-Tplus2-1 | [5, 3499, 517] | **[5, 100, 517]** | 517 | 5 | 3499 |
| vsw-IFS-NEMO-hist-1 | [9131, 2067] | **[100, 2067]** | 2067 | — | 9131 |
| vsw-IFS-FESOM-hist-1 | [9131, 2067] | **[100, 2067]** | 2067 | — | 9131 |
| vsw-ICON-hist-1 | [9131, 2067] | **[100, 2067]** | 2067 | — | 9131 |

**All variables float64 (little-endian). No scale_factor/add_offset. FillValue = NaN.**

The `2t` store has an explicit `realization` coordinate of shape [1]; zarr-layer must address it
with `{selected: 0, type: 'index'}` — it cannot be omitted.

### Time axes

| Group | time units | n_time | Date range |
|---|---|---|---|
| story-nudging (all scenarios) | `days since 2017-01-01T12:00:00` proleptic_gregorian | 3499 | 2017-01-01 → **2026-07-31** (daily) VERIFIED |
| IFS-NEMO / IFS-FESOM / ICON hist | `days since 1990-01-01T12:00:00` proleptic_gregorian | 9131 | 1990-01-01 → 2014-12-31 (25 years, daily) VERIFIED |
| IFS-NEMO / IFS-FESOM / ICON SSP3-7.0 | `days since 2015-01-01T12:00:00` (expected) | 12 784 | 2015-01-01 → **2049-12-31** (35 years, daily) INFERRED from STAC description |

### HEALPix order

Verification method: `healpy.ang2pix(nside, θ, φ, nest=True)` → `pix2ang` round-trip;
deviation < 10⁻¹² ° confirms NESTED encoding and order.

| Store verified | n_points | HEALPix order | nside | Resolution | max deviation | Status |
|---|---|---|---|---|---|---|
| gen2-2t-hist (lat/lon array) | 517 | **9** | 512 | ~12.7 km | 6.7 × 10⁻¹³ ° | VERIFIED |
| gen2-vsw-hist-1 (lat/lon array) | 517 | **9** | 512 | ~12.7 km | 6.7 × 10⁻¹³ ° | VERIFIED |
| vsw-IFS-NEMO-hist-1 (lat/lon array) | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° | VERIFIED |
| vsw-IFS-FESOM-hist-1 (lat/lon array) | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° | VERIFIED |
| vsw-ICON-hist-1 (lat/lon array) | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° | VERIFIED |
| gen2-vsw-cont-1, Tplus2-1 (lat/lon) | 517 | **9** | 512 | ~12.7 km | — | INFERRED — same n_points, cell-ID sets not compared |
| story-nudging hist/2, hist/3, etc. (lat/lon) | 517 | **9** | 512 | ~12.7 km | — | INFERRED — same n_points, cell-ID sets not compared |
| IFS-NEMO, IFS-FESOM, ICON SSP3-7.0 (lat/lon) | 2067 | **10** | 1024 | ~6.4 km | — | INFERRED — same n_points, cell-ID sets not compared |
| IFS-NEMO, IFS-FESOM, ICON hist/2, hist/3 | 2067 | **10** | 1024 | ~6.4 km | — | INFERRED — same n_points, cell-ID sets not compared |

### Chunk sizes and download cost

Each map step (selector change) downloads exactly one chunk covering 100 days.
Scrubbing across the full time axis downloads one new chunk per 100 days.

| Store ID | Chunk shape | Compressed chunk ¹ | Chunks for full time pass | Total bytes, full pass |
|---|---|---|---|---|
| gen2-2t-hist | [1, 100, 517] | **168 KB** | ceil(3499/100) = **35** | ~5.9 MB |
| gen2-vsw-hist-1 | [5, 100, 517] | **933 KB** | 35 | ~32.7 MB |
| gen2-vsw-cont-1 | [5, 100, 517] | **936 KB** | 35 | ~32.8 MB |
| gen2-vsw-Tplus2-1 | [5, 100, 517] | **925 KB** | 35 | ~32.4 MB |
| vsw-IFS-NEMO-hist-1 | [100, 2067] | **731 KB** | ceil(9131/100) = **92** | ~67.3 MB |
| vsw-IFS-FESOM-hist-1 | [100, 2067] | **737 KB** | 92 | ~67.8 MB |
| vsw-ICON-hist-1 | [100, 2067] | **484 KB** | 92 | ~44.5 MB |

¹ Compressed size of the first chunk (chunk key `c/0/0/0` or `c/0/0`), measured via full download.
  Chunk size varies across the time axis; later chunks (especially the last partial chunk) will be smaller.
  ScenarioMIP SSP3-7.0 stores not measured; similar sizes expected (ceil(12784/100) = **128** chunks per full pass).

A single step load (the common case) always costs one chunk. The vsw gen2 chunk spans all 5
realizations simultaneously — switching realization does not trigger a new download.

### VSW value ranges

All samples are from the **first 100-day chunk only** (approx. Jan–Apr for story-nudging starting
2017-01-01; Jan–Apr 1990 for ScenarioMIP hist starting 1990-01-01). These are winter/spring
values; summer and autumn chunks may contain higher or lower extremes. Do not treat these as
seasonally balanced ranges.

| Store | Sample period | min (m³/m³) | max (m³/m³) | mean (m³/m³) | n_NaN | Suggested clim | Note |
|---|---|---|---|---|---|---|---|
| gen2-2t-hist | Jan–Apr 2017 | 245.4 K | 293.2 K | 275.2 K | 0 | `[250, 300]` | Temperature; seasonal range wider |
| gen2-vsw-hist-1 | Jan–Apr 2017 | 0.097 | 0.730 | 0.348 | 0 | `[0.05, 0.75]` | Max 0.73 clips at [0.05, 0.65] |
| gen2-vsw-cont-1 | Jan–Apr 2017 | 0.094 | 0.681 | 0.347 | 0 | `[0.05, 0.70]` | Max 0.68 clips at [0.05, 0.65] |
| gen2-vsw-Tplus2-1 | Jan–Apr 2017 | 0.121 | 0.741 | 0.352 | 0 | `[0.05, 0.75]` | Max 0.74 clips at [0.05, 0.65] |
| vsw-IFS-NEMO-hist-1 | Jan–Apr 1990 | 0.044 | 0.607 | 0.375 | 0 | `[0.02, 0.65]` | Within [0.05, 0.65]; lower tail clips near 0.04 |
| vsw-IFS-FESOM-hist-1 | Jan–Apr 1990 | 0.039 | 0.606 | 0.356 | 0 | `[0.02, 0.65]` | Within [0.05, 0.65]; lower tail clips near 0.04 |
| vsw-ICON-hist-1 | Jan–Apr 1990 | 0.024 | 0.461 | 0.299 | 0 | `[0.02, 0.50]` | Well within [0.05, 0.65] but upper end is model-low |

The [0.05, 0.65] range from v1 would **clip** story-nudging hist/1, cont/1, and Tplus2/1 at the high
end (observed maxima 0.68–0.74 in winter). Summer values are likely higher. Use per-store clim or
a conservative `[0.02, 0.80]` if displaying multiple stores on the same scale.

---

## Render-readiness summary

| Group | Per-step download | Render-ready? | Notes |
|---|---|---|---|
| IFS-FESOM-story-nudging (all scenarios, all levels) | 168–936 KB | **Yes** | Order 9, 517 pts, 100-day chunks |
| IFS-NEMO / IFS-FESOM / ICON hist (level 1–3) | 484–737 KB | **Yes** | Order 10, 2067 pts, 100-day chunks |
| IFS-NEMO / IFS-FESOM / ICON SSP3-7.0 (level 1–3) | ~500–750 KB (INFERRED) | Likely yes | Same store structure; not inspected |
| Gen1 main Austria store (zarr v3) | 24–60 MB per chunk (full time axis per chunk) | **No** | Entire time axis in one chunk; impractical for step-by-step browsing |
| snowDepth store | N/A | **No** | Returns 404 |

---

## CORS and proxy

`objects.eodc.eu` returns no `Access-Control-Allow-Origin` header. All browser-side reads
must go through the `/objects-eodc` → `https://objects.eodc.eu` proxy.
Range requests are supported (`Accept-Ranges: bytes`, HTTP 206). VERIFIED.

Bucket path contains a colon (`68e13833a1624f43ba2cac01376a18af:destine-climate-dt`).
Colons are valid in URL path segments (RFC 3986 §3.3) and pass through the proxy unchanged.

---

## Notes for zarr-stores.yml

- All story-nudging stores share the 517-point lat/lon grid (order 9). INFERRED — cell-ID sets across levels and scenarios not compared.
- All ScenarioMIP stores share the 2067-point lat/lon grid (order 10). INFERRED — cell-ID sets across models, levels, and scenarios not compared.
- Level (1/2/3) = soil layer; they are separate store URLs, not an extra_selector dimension.
- The `2t` array has an explicit `realization` coordinate (shape [1]). zarr-layer must address it with `{selected: 0, type: 'index'}` via an `extra_selector` with `index_selector: true` or by ensuring `cell-sources.ts` defaults the missing dim to index 0.
- The vsw gen2 stores have `realization` shape [5]; use `extra_selector` with `index_selector: true` and options 0–4.
- `index_time_selector: true` is implied by `healpix_cells` being set; no need to set it explicitly.
- For daily time axes, `time_steps_per_day: 1`; `time_start` = ISO epoch from the `units` string.
