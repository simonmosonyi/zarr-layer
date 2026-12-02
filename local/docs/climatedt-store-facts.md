# DestinE Climate DT — store facts

Inspection date: 2026-12-01.
All numbers VERIFIED from live HTTP fetches unless marked INFERRED. No auth required (public bucket).
Full machine-readable output: `docs/climatedt-store-facts.json`.

---

## Corrections to v1 of this document

The following errors were present in the first version (same date) and are fixed throughout this file:

| #   | Error                                                                     | Correction                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Chunk shapes were listed as the full array shapes (e.g. `[1, 3499, 517]`) | Actual chunk shapes are `[1, 100, 517]`, `[5, 100, 517]`, and `[100, 2067]` — 100-day chunks in the time axis. All per-step and full-pass costs have been recomputed.                                                                                                         |
| 2   | Story-nudging time axis end stated as "2026-07-19"                        | Correct end date is **2026-07-31** (index 3498 = 3498 days after 2017-01-01).                                                                                                                                                                                                 |
| 3   | SSP3-7.0 range stated as "2015–2100"                                      | Actual extent is **2015-01-01 → 2049-12-31** (12 784 days, 35 years from STAC description; last index 12 783 from epoch 2015-01-01). Not independently verified — from STAC item description.                                                                                 |
| 4   | `2t` said to lack a realization dimension                                 | The `2t` array has shape `[1, 3499, 517]` with an explicit `realization` coordinate of length 1. The dimension exists; it is not a singleton that can be ignored. zarr-layer must index it as `{selected: 0, type: 'index'}`.                                                 |
| 5   | Gen1 main store characterised as "24–60 MB per time step"                 | The 24–60 MB figure is the **compressed chunk size** for that store; each chunk spans the full time axis, so one chunk gives all time steps (not one). The store is still not map-ready because to read a single time step you must download and decompress the entire chunk. |
| 6   | Single `clim: [0.05, 0.65]` recommended for all VSW stores                | The [0.05, 0.65] range clips story-nudging hist/1 (max 0.73), cont/1 (max 0.68), and Tplus2/1 (max 0.74). Per-store recommendations are given below, with the caveat that all samples are from the first 100 days (winter/spring) only — summer values may differ.            |
| 7   | HEALPix table header said "(all scenarios)" for story-nudging             | The order 9 verification was performed on hist/1 lat/lon only. That all scenarios and all soil levels share the same 517-point grid is INFERRED (same n_points, same order), not independently verified by comparing cell-ID sets.                                            |

---

## STAC catalogue

| Collection          | URL                                                              |
| ------------------- | ---------------------------------------------------------------- |
| `climatedt-vsw`     | https://catalogue.services.eodc.eu/collections/climatedt-vsw     |
| `climatedt-austria` | https://catalogue.services.eodc.eu/collections/climatedt-austria |

40 STAC assets across both collections.

### climatedt-vsw asset tree

| Item                    | Asset key | Store path (relative to bucket root)              |
| ----------------------- | --------- | ------------------------------------------------- |
| IFS-FESOM-story-nudging | hist-1    | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/1      |
| IFS-FESOM-story-nudging | hist-2    | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/2      |
| IFS-FESOM-story-nudging | hist-3    | vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/3      |
| IFS-FESOM-story-nudging | cont-1    | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1      |
| IFS-FESOM-story-nudging | cont-2    | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/2      |
| IFS-FESOM-story-nudging | cont-3    | vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/3      |
| IFS-FESOM-story-nudging | Tplus2-1  | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/1 |
| IFS-FESOM-story-nudging | Tplus2-2  | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/2 |
| IFS-FESOM-story-nudging | Tplus2-3  | vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/3 |
| IFS-NEMO                | hist-1    | vsw/zarr/IFS-NEMO.zarr/hist/1                     |
| IFS-NEMO                | hist-2    | vsw/zarr/IFS-NEMO.zarr/hist/2                     |
| IFS-NEMO                | hist-3    | vsw/zarr/IFS-NEMO.zarr/hist/3                     |
| IFS-NEMO                | ssp3-1    | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/1                 |
| IFS-NEMO                | ssp3-2    | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/2                 |
| IFS-NEMO                | ssp3-3    | vsw/zarr/IFS-NEMO.zarr/SSP3-7.0/3                 |
| IFS-FESOM               | hist-1    | vsw/zarr/IFS-FESOM.zarr/hist/1                    |
| IFS-FESOM               | hist-2    | vsw/zarr/IFS-FESOM.zarr/hist/2                    |
| IFS-FESOM               | hist-3    | vsw/zarr/IFS-FESOM.zarr/hist/3                    |
| IFS-FESOM               | ssp3-1    | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/1                |
| IFS-FESOM               | ssp3-2    | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/2                |
| IFS-FESOM               | ssp3-3    | vsw/zarr/IFS-FESOM.zarr/SSP3-7.0/3                |
| ICON                    | hist-1    | vsw/zarr/ICON2.zarr/hist/1                        |
| ICON                    | hist-2    | vsw/zarr/ICON2.zarr/hist/2                        |
| ICON                    | hist-3    | vsw/zarr/ICON2.zarr/hist/3                        |
| ICON                    | ssp3-1    | vsw/zarr/ICON2.zarr/SSP3-7.0/1                    |
| ICON                    | ssp3-2    | vsw/zarr/ICON2.zarr/SSP3-7.0/2                    |
| ICON                    | ssp3-3    | vsw/zarr/ICON2.zarr/SSP3-7.0/3                    |

**Level** (1/2/3) = soil layer (depth level), not ensemble realization.

---

## Inspected stores

Only Gen2 IFS-FESOM-story-nudging and ScenarioMIP hist/1 stores are inspected here.
Gen1 Austria stores (IFS-NEMO/ICON main group, zarr v3) have per-chunk sizes of 24–60 MB
where each chunk spans the full time axis — to read any single time step the entire chunk
must be downloaded and decompressed. Not map-ready; excluded from this inspection.

### Array layouts

Chunk shapes confirmed from consolidated `zarr.json`. Time axis is chunked in 100-day blocks.

| Store ID             | Variable shape | Chunk shape       | n_points | realization dim    | n_time |
| -------------------- | -------------- | ----------------- | -------- | ------------------ | ------ |
| gen2-2t-hist         | [1, 3499, 517] | **[1, 100, 517]** | 517      | 1 (always index 0) | 3499   |
| gen2-vsw-hist-1      | [5, 3499, 517] | **[5, 100, 517]** | 517      | 5                  | 3499   |
| gen2-vsw-cont-1      | [5, 3499, 517] | **[5, 100, 517]** | 517      | 5                  | 3499   |
| gen2-vsw-Tplus2-1    | [5, 3499, 517] | **[5, 100, 517]** | 517      | 5                  | 3499   |
| vsw-IFS-NEMO-hist-1  | [9131, 2067]   | **[100, 2067]**   | 2067     | —                  | 9131   |
| vsw-IFS-FESOM-hist-1 | [9131, 2067]   | **[100, 2067]**   | 2067     | —                  | 9131   |
| vsw-ICON-hist-1      | [9131, 2067]   | **[100, 2067]**   | 2067     | —                  | 9131   |

**All variables float64 (little-endian). No scale_factor/add_offset. FillValue = NaN.**

The `2t` store has an explicit `realization` coordinate of shape [1]; zarr-layer must address it
with `{selected: 0, type: 'index'}` — it cannot be omitted.

### Time axes

| Group                                | time units                                           | n_time | Date range                                                                   |
| ------------------------------------ | ---------------------------------------------------- | ------ | ---------------------------------------------------------------------------- |
| story-nudging (all scenarios)        | `days since 2017-01-01T12:00:00` proleptic_gregorian | 3499   | 2017-01-01 → **2026-07-31** (daily) VERIFIED                                 |
| IFS-NEMO / IFS-FESOM / ICON hist     | `days since 1990-01-01T12:00:00` proleptic_gregorian | 9131   | 1990-01-01 → 2014-12-31 (25 years, daily) VERIFIED                           |
| IFS-NEMO / IFS-FESOM / ICON SSP3-7.0 | `days since 2015-01-01T12:00:00` (expected)          | 12 784 | 2015-01-01 → **2049-12-31** (35 years, daily) INFERRED from STAC description |

### HEALPix order

Verification method: `healpy.ang2pix(nside, θ, φ, nest=True)` → `pix2ang` round-trip;
deviation < 10⁻¹² ° confirms NESTED encoding and order.

| Store verified                               | n_points | HEALPix order | nside | Resolution | max deviation | Status                                              |
| -------------------------------------------- | -------- | ------------- | ----- | ---------- | ------------- | --------------------------------------------------- |
| gen2-2t-hist (lat/lon array)                 | 517      | **9**         | 512   | ~12.7 km   | 6.7 × 10⁻¹³ ° | VERIFIED                                            |
| gen2-vsw-hist-1 (lat/lon array)              | 517      | **9**         | 512   | ~12.7 km   | 6.7 × 10⁻¹³ ° | VERIFIED                                            |
| vsw-IFS-NEMO-hist-1 (lat/lon array)          | 2067     | **10**        | 1024  | ~6.4 km    | 6.8 × 10⁻¹³ ° | VERIFIED                                            |
| vsw-IFS-FESOM-hist-1 (lat/lon array)         | 2067     | **10**        | 1024  | ~6.4 km    | 6.8 × 10⁻¹³ ° | VERIFIED                                            |
| vsw-ICON-hist-1 (lat/lon array)              | 2067     | **10**        | 1024  | ~6.4 km    | 6.8 × 10⁻¹³ ° | VERIFIED                                            |
| gen2-vsw-cont-1, Tplus2-1 (lat/lon)          | 517      | **9**         | 512   | ~12.7 km   | —             | INFERRED — same n_points, cell-ID sets not compared |
| story-nudging hist/2, hist/3, etc. (lat/lon) | 517      | **9**         | 512   | ~12.7 km   | —             | INFERRED — same n_points, cell-ID sets not compared |
| IFS-NEMO, IFS-FESOM, ICON SSP3-7.0 (lat/lon) | 2067     | **10**        | 1024  | ~6.4 km    | —             | INFERRED — same n_points, cell-ID sets not compared |
| IFS-NEMO, IFS-FESOM, ICON hist/2, hist/3     | 2067     | **10**        | 1024  | ~6.4 km    | —             | INFERRED — same n_points, cell-ID sets not compared |

### Chunk sizes and download cost

Each map step (selector change) downloads exactly one chunk covering 100 days.
Scrubbing across the full time axis downloads one new chunk per 100 days.

| Store ID             | Chunk shape   | Compressed chunk ¹ | Chunks for full time pass | Total bytes, full pass |
| -------------------- | ------------- | ------------------ | ------------------------- | ---------------------- |
| gen2-2t-hist         | [1, 100, 517] | **168 KB**         | ceil(3499/100) = **35**   | ~5.9 MB                |
| gen2-vsw-hist-1      | [5, 100, 517] | **933 KB**         | 35                        | ~32.7 MB               |
| gen2-vsw-cont-1      | [5, 100, 517] | **936 KB**         | 35                        | ~32.8 MB               |
| gen2-vsw-Tplus2-1    | [5, 100, 517] | **925 KB**         | 35                        | ~32.4 MB               |
| vsw-IFS-NEMO-hist-1  | [100, 2067]   | **731 KB**         | ceil(9131/100) = **92**   | ~67.3 MB               |
| vsw-IFS-FESOM-hist-1 | [100, 2067]   | **737 KB**         | 92                        | ~67.8 MB               |
| vsw-ICON-hist-1      | [100, 2067]   | **484 KB**         | 92                        | ~44.5 MB               |

¹ Compressed size of the first chunk (chunk key `c/0/0/0` or `c/0/0`), measured via full download.
Chunk size varies across the time axis; later chunks (especially the last partial chunk) will be smaller.
SSP3-7.0 stores not measured here; measured in v2 below (ceil(12784/100) = **128** chunks per full pass).

A single step load (the common case) always costs one chunk. The vsw gen2 chunk spans all 5
realizations simultaneously — switching realization does not trigger a new download.

### VSW value ranges

All samples are from the **first 100-day chunk only** (approx. Jan–Apr for story-nudging starting
2017-01-01; Jan–Apr 1990 for ScenarioMIP hist starting 1990-01-01). These are winter/spring
values; summer and autumn chunks may contain higher or lower extremes. Do not treat these as
seasonally balanced ranges.

| Store                | Sample period | min (m³/m³) | max (m³/m³) | mean (m³/m³) | n_NaN | Suggested clim | Note                                                |
| -------------------- | ------------- | ----------- | ----------- | ------------ | ----- | -------------- | --------------------------------------------------- |
| gen2-2t-hist         | Jan–Apr 2017  | 245.4 K     | 293.2 K     | 275.2 K      | 0     | `[250, 300]`   | Temperature; seasonal range wider                   |
| gen2-vsw-hist-1      | Jan–Apr 2017  | 0.097       | 0.730       | 0.348        | 0     | `[0.05, 0.75]` | Max 0.73 clips at [0.05, 0.65]                      |
| gen2-vsw-cont-1      | Jan–Apr 2017  | 0.094       | 0.681       | 0.347        | 0     | `[0.05, 0.70]` | Max 0.68 clips at [0.05, 0.65]                      |
| gen2-vsw-Tplus2-1    | Jan–Apr 2017  | 0.121       | 0.741       | 0.352        | 0     | `[0.05, 0.75]` | Max 0.74 clips at [0.05, 0.65]                      |
| vsw-IFS-NEMO-hist-1  | Jan–Apr 1990  | 0.044       | 0.607       | 0.375        | 0     | `[0.02, 0.65]` | Within [0.05, 0.65]; lower tail clips near 0.04     |
| vsw-IFS-FESOM-hist-1 | Jan–Apr 1990  | 0.039       | 0.606       | 0.356        | 0     | `[0.02, 0.65]` | Within [0.05, 0.65]; lower tail clips near 0.04     |
| vsw-ICON-hist-1      | Jan–Apr 1990  | 0.024       | 0.461       | 0.299        | 0     | `[0.02, 0.50]` | Well within [0.05, 0.65] but upper end is model-low |

The [0.05, 0.65] range from v1 would **clip** story-nudging hist/1, cont/1, and Tplus2/1 at the high
end (observed maxima 0.68–0.74 in winter). Summer values are likely higher. Use per-store clim or
a conservative `[0.02, 0.80]` if displaying multiple stores on the same scale.

---

## Render-readiness summary

| Group                                               | Per-step download                             | Render-ready? | Notes                                                                |
| --------------------------------------------------- | --------------------------------------------- | ------------- | -------------------------------------------------------------------- |
| IFS-FESOM-story-nudging (all scenarios, all levels) | 168–936 KB                                    | **Yes**       | Order 9, 517 pts, 100-day chunks                                     |
| IFS-NEMO / IFS-FESOM / ICON hist (level 1–3)        | 484–737 KB                                    | **Yes**       | Order 10, 2067 pts, 100-day chunks                                   |
| IFS-NEMO / IFS-FESOM / ICON SSP3-7.0 (level 1–3)    | ~500–750 KB (INFERRED)                        | Likely yes    | Same store structure; not inspected                                  |
| Gen1 main Austria store (zarr v3)                   | 24–60 MB per chunk (full time axis per chunk) | **No**        | Entire time axis in one chunk; impractical for step-by-step browsing |
| snowDepth store                                     | N/A                                           | **No**        | Returns 404                                                          |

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
- All IFS-NEMO / IFS-FESOM / ICON hist + SSP3-7.0 stores share the 2067-point lat/lon grid (order 10). VERIFIED in v2 — all 45 pairwise cell-set comparisons EQUAL (see below).
- Level (1/2/3) = soil layer; they are separate store URLs, not an extra_selector dimension.
- The `2t` array has an explicit `realization` coordinate (shape [1]). zarr-layer must address it with `{selected: 0, type: 'index'}` via an `extra_selector` with `index_selector: true` or by ensuring `cell-sources.ts` defaults the missing dim to index 0.
- The vsw gen2 stores have `realization` shape [5]; use `extra_selector` with `index_selector: true` and options 0–4.
- `index_time_selector: true` is implied by `healpix_cells` being set; no need to set it explicitly.
- For daily time axes, `time_steps_per_day: 1`; `time_start` = ISO epoch from the `units` string.

---

## Generation 2 — full inspection (v2)

Extended inspection: 2026-12-01. 31 target store groups, 107.5 MB downloaded (120 MB budget).  
Full machine-readable output: `docs/climatedt-store-facts-v2.json`.

All 31 Gen2 stores are map-ready. Terminology note: the stores covering 1990–2014 are referred to as **hist** (historical simulation); those covering 2015–2049 as **SSP3-7.0** (projection). Both are distinct from the story-nudging experiments.

### Additional climatedt-austria Gen2 assets

Three Gen2 store URLs are reachable via `climatedt-austria` STAC items but not listed in the v1 asset tree:

| STAC item                    | Asset key   | Variable        | Store URL suffix                                 |
| ---------------------------- | ----------- | --------------- | ------------------------------------------------ |
| `2t-IFS-FESOM-story-nudging` | `hist`      | 2m temperature  | `2t/zarr/IFS_FESOM_story_nudging.zarr/hist`      |
| `2t-IFS-FESOM-story-nudging` | `cont`      | 2m temperature  | `2t/zarr/IFS_FESOM_story_nudging.zarr/cont`      |
| `2t-IFS-FESOM-story-nudging` | `Tplus2.0K` | 2m temperature  | `2t/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K` |
| `sd-IFS-FESOM-story-nudging` | `hist`      | snow depth (sd) | `sd/zarr/IFS_FESOM_story_nudging.zarr/hist`      |

The `2t` cont and Tplus2.0K stores are identical in structure to `2t-sn-hist` measured in v1. The `sd` store is float32 (not float64); all others are float64.

---

### All groups: grid properties

All story-nudging stores (517 pt): bbox lon [9.55, 17.02], lat [46.47, 48.92], area ≈ 83 829 km².  
All hist/SSP3-7.0 stores (2067 pt): same bbox, area ≈ 83 829 km².  
HEALPix NESTED, verified by healpy round-trip (max deviation < 10⁻¹² °). Zero duplicates in all stores.

| Store ID         | Variable     | HEALPix order | n pts | Dups | levelist values |
| ---------------- | ------------ | ------------- | ----- | ---- | --------------- |
| vsw-sn-hist-1    | vsw          | 9 VERIFIED    | 517   | 0    | [1.0]           |
| vsw-sn-hist-2    | vsw          | 9 VERIFIED    | 517   | 0    | [2.0]           |
| vsw-sn-hist-3    | vsw          | 9 VERIFIED    | 517   | 0    | [3.0]           |
| vsw-sn-cont-1    | vsw          | 9 VERIFIED    | 517   | 0    | [1.0]           |
| vsw-sn-cont-2    | vsw          | 9 VERIFIED    | 517   | 0    | [2.0]           |
| vsw-sn-cont-3    | vsw          | 9 VERIFIED    | 517   | 0    | [3.0]           |
| vsw-sn-Tplus2-1  | vsw          | 9 VERIFIED    | 517   | 0    | [1.0]           |
| vsw-sn-Tplus2-2  | vsw          | 9 VERIFIED    | 517   | 0    | [2.0]           |
| vsw-sn-Tplus2-3  | vsw          | 9 VERIFIED    | 517   | 0    | [3.0]           |
| 2t-sn-hist       | 2t           | 9 VERIFIED    | 517   | 0    | [0.0]           |
| 2t-sn-cont       | 2t           | 9 VERIFIED    | 517   | 0    | [0.0]           |
| 2t-sn-Tplus2     | 2t           | 9 VERIFIED    | 517   | 0    | [0.0]           |
| sd-sn-hist       | sd (float32) | 9 VERIFIED    | 517   | 0    | [0.0]           |
| vsw-nemo-hist-1  | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-nemo-hist-2  | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-nemo-hist-3  | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |
| vsw-nemo-ssp3-1  | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-nemo-ssp3-2  | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-nemo-ssp3-3  | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |
| vsw-fesom-hist-1 | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-fesom-hist-2 | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-fesom-hist-3 | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |
| vsw-fesom-ssp3-1 | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-fesom-ssp3-2 | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-fesom-ssp3-3 | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |
| vsw-icon-hist-1  | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-icon-hist-2  | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-icon-hist-3  | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |
| vsw-icon-ssp3-1  | vsw          | 10 VERIFIED   | 2067  | 0    | [1.0]           |
| vsw-icon-ssp3-2  | vsw          | 10 VERIFIED   | 2067  | 0    | [2.0]           |
| vsw-icon-ssp3-3  | vsw          | 10 VERIFIED   | 2067  | 0    | [3.0]           |

All story-nudging stores (vsw + 2t + sd) share one epoch: `days since 2017-01-01T12:00:00 proleptic_gregorian`, 3 499 daily steps, **2017-01-01 → 2026-07-31**. VERIFIED for all 13 stores.  
All hist stores share epoch `days since 1990-01-01T12:00:00`, 9 131 steps, **1990-01-01 → 2014-12-31**. VERIFIED for all 9 stores.  
All SSP3-7.0 stores share epoch `days since 2015-01-01T12:00:00`, 12 784 steps, **2015-01-01 → 2049-12-31**. VERIFIED for all 9 stores (was INFERRED in v1).  
No gaps, no non-daily steps in any store.

---

### All groups: chunk costs

One map step = one chunk download. vsw story-nudging chunks include all 5 realizations; switching realization is free. Full-pass estimate = first + (n_chunks−2) × mid + last.

**517-point stores (story-nudging) — 35 chunks per pass**

| Store ID        | Chunk shape   | 1st / mid / last (KB) | Full-pass est. | Map-ready |
| --------------- | ------------- | --------------------- | -------------- | --------- |
| vsw-sn-hist-1   | [5, 100, 517] | 933 / 962 / 971       | ~34 MB         | Yes       |
| vsw-sn-hist-2   | [5, 100, 517] | 952 / 996 / 968       | ~35 MB         | Yes       |
| vsw-sn-hist-3   | [5, 100, 517] | 901 / 945 / 993       | ~32 MB         | Yes       |
| vsw-sn-cont-1   | [5, 100, 517] | 935 / 958 / 968       | ~33 MB         | Yes       |
| vsw-sn-cont-2   | [5, 100, 517] | 956 / 980 / 973       | ~34 MB         | Yes       |
| vsw-sn-cont-3   | [5, 100, 517] | 889 / 947 / 993       | ~32 MB         | Yes       |
| vsw-sn-Tplus2-1 | [5, 100, 517] | 925 / 962 / 973       | ~33 MB         | Yes       |
| vsw-sn-Tplus2-2 | [5, 100, 517] | 948 / 993 / 973       | ~34 MB         | Yes       |
| vsw-sn-Tplus2-3 | [5, 100, 517] | 927 / 958 / 995       | ~33 MB         | Yes       |
| 2t-sn-hist      | [1, 100, 517] | 168 / 167 / 166       | ~5.7 MB        | Yes       |
| 2t-sn-cont      | [1, 100, 517] | 168 / 167 / 166       | ~5.7 MB        | Yes       |
| 2t-sn-Tplus2    | [1, 100, 517] | 168 / 167 / 166       | ~5.7 MB        | Yes       |
| sd-sn-hist      | [1, 100, 517] | 135 / 56 / 26         | ~2 MB          | Yes       |

The sd store's mid and last chunks are much smaller because the summer period (JJA) has near-zero snow depth and compresses to ~7 KB/chunk.

**2067-point stores (hist) — 92 chunks per pass**

| Store ID         | Chunk shape | 1st / mid / last (KB) | Full-pass est. | Map-ready |
| ---------------- | ----------- | --------------------- | -------------- | --------- |
| vsw-nemo-hist-1  | [100, 2067] | 730 / 750 / 223       | ~67 MB         | Yes       |
| vsw-nemo-hist-2  | [100, 2067] | 726 / 748 / 228       | ~67 MB         | Yes       |
| vsw-nemo-hist-3  | [100, 2067] | 741 / 763 / 237       | ~68 MB         | Yes       |
| vsw-fesom-hist-1 | [100, 2067] | 736 / 752 / 224       | ~67 MB         | Yes       |
| vsw-fesom-hist-2 | [100, 2067] | 734 / 754 / 229       | ~67 MB         | Yes       |
| vsw-fesom-hist-3 | [100, 2067] | 748 / 761 / 237       | ~68 MB         | Yes       |
| vsw-icon-hist-1  | [100, 2067] | 483 / 525 / 158       | ~47 MB         | Yes       |
| vsw-icon-hist-2  | [100, 2067] | 507 / 526 / 160       | ~47 MB         | Yes       |
| vsw-icon-hist-3  | [100, 2067] | 487 / 406 / 149       | ~36 MB         | Yes       |

**2067-point stores (SSP3-7.0) — 128 chunks per pass**

| Store ID         | Chunk shape | 1st / mid / last (KB) | Full-pass est. | Map-ready |
| ---------------- | ----------- | --------------------- | -------------- | --------- |
| vsw-nemo-ssp3-1  | [100, 2067] | 729 / 764 / 619       | ~95 MB         | Yes       |
| vsw-nemo-ssp3-2  | [100, 2067] | 725 / 757 / 628       | ~95 MB         | Yes       |
| vsw-nemo-ssp3-3  | [100, 2067] | 751 / 775 / 652       | ~97 MB         | Yes       |
| vsw-fesom-ssp3-1 | [100, 2067] | 741 / 772 / 611       | ~96 MB         | Yes       |
| vsw-fesom-ssp3-2 | [100, 2067] | 740 / 759 / 628       | ~95 MB         | Yes       |
| vsw-fesom-ssp3-3 | [100, 2067] | 758 / 778 / 649       | ~97 MB         | Yes       |
| vsw-icon-ssp3-1  | [100, 2067] | 485 / 506 / 431       | ~63 MB         | Yes       |
| vsw-icon-ssp3-2  | [100, 2067] | 510 / 517 / 437       | ~65 MB         | Yes       |
| vsw-icon-ssp3-3  | [100, 2067] | 505 / 307 / 337       | ~39 MB         | Yes       |

ICON level-3 SSP3-7.0 last chunk (337 KB) and mid chunk (307 KB) are unexpectedly smaller than level 1/2 — the deep soil layer is more compressible (less variance). This matches hist level 3 (406 KB mid) and the ICON overall tendency toward lower VSW values at depth.

SSP3-7.0 last chunks are noticeably larger than hist last chunks (~620–650 KB vs ~220–240 KB) because the SSP3-7.0 last chunk spans a full 100-day block ending 2049-12-31 whereas the hist last chunk is a ~31-day partial block (days 9100–9130).

---

### Cell-set identity

45 pairwise comparisons performed; all EQUAL. VERIFIED by sorting HEALPix NESTED pixel IDs from each store's lat/lon arrays and comparing with `np.array_equal`.

| Comparison group                                      | Pairs compared                    | Result                 |
| ----------------------------------------------------- | --------------------------------- | ---------------------- |
| (a) Same-experiment, different levels: sn/hist        | vsw-sn-hist-1 vs 2 vs 3 (3 pairs) | All EQUAL (517 cells)  |
| (a) Same-experiment, different levels: sn/cont        | vsw-sn-cont-1 vs 2 vs 3           | All EQUAL              |
| (a) Same-experiment, different levels: sn/Tplus2      | vsw-sn-Tplus2-1 vs 2 vs 3         | All EQUAL              |
| (a) Same-experiment, different levels: nemo/hist      | vsw-nemo-hist-1 vs 2 vs 3         | All EQUAL (2067 cells) |
| (a) Same-experiment, different levels: nemo/ssp3      | vsw-nemo-ssp3-1 vs 2 vs 3         | All EQUAL              |
| (a) Same-experiment, different levels: fesom/hist     | vsw-fesom-hist-1 vs 2 vs 3        | All EQUAL              |
| (a) Same-experiment, different levels: fesom/ssp3     | vsw-fesom-ssp3-1 vs 2 vs 3        | All EQUAL              |
| (a) Same-experiment, different levels: icon/hist      | vsw-icon-hist-1 vs 2 vs 3         | All EQUAL              |
| (a) Same-experiment, different levels: icon/ssp3      | vsw-icon-ssp3-1 vs 2 vs 3         | All EQUAL              |
| (b) Same-model, different experiments: sn vsw         | hist/1 vs cont/1 vs Tplus2/1      | All EQUAL (517 cells)  |
| (b) Same-model, different experiments: sn 2t          | 2t-hist vs cont vs Tplus2         | All EQUAL (517 cells)  |
| (b) Same-model, different experiments: nemo           | hist/1 vs ssp3/1                  | EQUAL (2067 cells)     |
| (b) Same-model, different experiments: fesom          | hist/1 vs ssp3/1                  | EQUAL                  |
| (b) Same-model, different experiments: icon           | hist/1 vs ssp3/1                  | EQUAL                  |
| (c) Same-resolution, different models: 517-pt level-1 | sn/hist vs sn/cont vs sn/Tplus2   | All EQUAL              |
| (c) Same-resolution, different models: 2067-pt hist   | nemo vs fesom vs icon (hist/1)    | All EQUAL (2067 cells) |
| (c) Same-resolution, different models: 2067-pt ssp3   | nemo vs fesom vs icon (ssp3/1)    | All EQUAL              |

**Cross-variable (story-nudging 517-pt):** vsw-sn-hist-1, 2t-sn-hist, sd-sn-hist all share the **identical 517-cell set**. VERIFIED.

Summary: all 517-pt story-nudging stores (vsw × 3 experiments × 3 levels + 2t × 3 experiments + sd × 1) share one fixed HEALPix NESTED order-9 grid. All 2067-pt stores (vsw × 3 models × 2 experiments × 3 levels) share one fixed HEALPix NESTED order-10 grid. No store uses a different grid from any other store at the same resolution. VERIFIED.

---

### Seasonal statistics

Level-1 stores only. Sampling: 8 evenly-spaced chunks for level-1 (covering ~23% of story-nudging, ~9% of hist/SSP3-7.0 time axes); 4 chunks for levels 2/3. Deeper-level p98 values are progressively lower for ICON (less dynamic range at depth) but similar for IFS-NEMO/FESOM. Units: m³/m³ for vsw, K for 2t, kg/m² for sd.

**VSW story-nudging (517-pt, all 5 realizations pooled)**

| Store           | Overall p2 | Overall p98 | DJF p98 | MAM p98 | JJA p98 | SON p98 |
| --------------- | ---------- | ----------- | ------- | ------- | ------- | ------- |
| vsw-sn-hist-1   | 0.14       | 0.44        | 0.43    | 0.44    | 0.44    | 0.44    |
| vsw-sn-cont-1   | 0.15       | 0.44        | 0.43    | 0.44    | 0.44    | 0.44    |
| vsw-sn-Tplus2-1 | 0.14       | 0.44        | 0.43    | 0.44    | 0.44    | 0.44    |

Suggested clim for all vsw story-nudging stores: **[0.05, 0.50]** (covers all levels; max observed ≈ 0.76 in isolated cells but p98 ≈ 0.44 across all seasons and experiments).

**2t story-nudging (K, single realization)**

| Store        | Overall p2 (K) | Overall p98 (K) | DJF p98 | MAM p98 | JJA p98 | SON p98 |
| ------------ | -------------- | --------------- | ------- | ------- | ------- | ------- |
| 2t-sn-hist   | 265.1          | 300.4           | 283.6   | 295.5   | 303.2   | 298.7   |
| 2t-sn-cont   | 264.2          | 298.9           | 283.1   | 294.7   | 301.5   | 297.1   |
| 2t-sn-Tplus2 | 267.2          | 302.0           | 285.4   | 296.9   | 304.8   | 300.2   |

Suggested clim per experiment: **[260, 305] K** covers all three. Note summer (JJA) p98 ≈ 303–305 K — a fixed [260, 305] K clips about 2% of summer values by definition.

**sd story-nudging (kg/m², single realization, float32)**

| Store      | Overall p2 | Overall p98 | DJF p98 | MAM p98 | JJA p98 | SON p98 |
| ---------- | ---------- | ----------- | ------- | ------- | ------- | ------- |
| sd-sn-hist | 0.0        | 496.6       | 418.7   | 582.1   | 0.7     | 182.7   |

Strong seasonal signal: JJA is essentially zero (summer snowmelt complete); DJF and especially MAM (melting) peak above 500 kg/m². Suggested clim: **[0, 600] kg/m²** for year-round display, or **[0, 500] kg/m²** to clip ~2% of spring values and improve contrast in the winter/autumn range.

**VSW hist stores (2067-pt, IFS-NEMO level-1)**

| Store            | Overall p2 | Overall p98 | DJF p98 | MAM p98 | JJA p98 | SON p98 |
| ---------------- | ---------- | ----------- | ------- | ------- | ------- | ------- |
| vsw-nemo-hist-1  | 0.15       | 0.44        | 0.44    | 0.44    | 0.46    | 0.45    |
| vsw-fesom-hist-1 | 0.14       | 0.44        | 0.44    | 0.44    | 0.45    | 0.45    |
| vsw-icon-hist-1  | 0.10       | 0.41        | 0.42    | 0.41    | 0.40    | 0.40    |

**VSW SSP3-7.0 stores (2067-pt, level-1)**

| Store            | Overall p2 | Overall p98 | DJF p98 | MAM p98 | JJA p98 ² | SON p98 |
| ---------------- | ---------- | ----------- | ------- | ------- | --------- | ------- |
| vsw-nemo-ssp3-1  | 0.20       | 0.44        | 0.44    | 0.44    | —         | 0.45    |
| vsw-fesom-ssp3-1 | 0.20       | 0.44        | 0.44    | 0.44    | —         | 0.45    |
| vsw-icon-ssp3-1  | 0.18       | 0.42        | 0.42    | 0.42    | —         | 0.41    |

² JJA missing for ssp3 level-1 — the 8 evenly-spaced chunks sampled from a 12 784-day axis did not fall in any JJA month for these stores.

Suggested clim for 2067-pt vsw stores: **[0.05, 0.50]** for IFS-NEMO/FESOM, **[0.05, 0.45]** for ICON (systematically lower values). At level 3, ICON p98 drops to 0.31–0.33; use **[0.05, 0.35]** for ICON level-3 to avoid a washed-out display.

---

### STAC mismatches (data vs. catalogue)

| #   | Collection / item / asset                                    | STAC field          | STAC value                        | Actual                                                                        |
| --- | ------------------------------------------------------------ | ------------------- | --------------------------------- | ----------------------------------------------------------------------------- |
| 1   | `climatedt-austria / 2t-IFS-FESOM-story-nudging / hist`      | title               | "SD IFS-FESOM story-nudging hist" | Variable is 2m temperature (2t), not snow depth (sd)                          |
| 2   | `climatedt-austria / 2t-IFS-FESOM-story-nudging / cont`      | title               | "SD IFS-FESOM story-nudging cont" | Same error — should say 2T                                                    |
| 3   | `climatedt-austria / 2t-IFS-FESOM-story-nudging / Tplus2.0K` | title               | "Tplus2.0K"                       | No variable name; should be "2T IFS-FESOM story-nudging Tplus2.0K" or similar |
| 4   | All story-nudging items (vsw, 2t, sd)                        | description `Time:` | "Time: 2017-2025"                 | Actual last date is **2026-07-31** (3 498 days after epoch) VERIFIED          |

---

### Map-viewer status

**All 31 Gen2 stores are map-ready today.** Key facts for integration:

- **517-pt grid (story-nudging):** HEALPix NESTED order 9 (~12.7 km), all 13 stores share the same cell set. Per-step cost: vsw ~900–1 000 KB (all 5 realizations), 2t ~167 KB, sd ~7–135 KB (varies by season).
- **2067-pt grid (hist + SSP3-7.0):** HEALPix NESTED order 10 (~6.4 km), all 18 stores share the same cell set. Per-step cost: IFS-NEMO/FESOM ~720–780 KB, ICON ~485–520 KB (IFS models compress less than ICON).
- **Time coverage:** story-nudging 2017-01-01 → 2026-07-31 (daily); hist 1990-01-01 → 2014-12-31 (daily); SSP3-7.0 2015-01-01 → 2049-12-31 (daily).
- **No NaN values** in any vsw or 2t chunk. sd has zero NaN; all-zero summer chunks compress to ~7 KB.
- **sd variable is float32.** zarr-layer decompression must pass `dtype="<f4"` for sd; all other variables are float64 `"<f8"`.
- **CORS:** `objects.eodc.eu` requires the `/objects-eodc` → `https://objects.eodc.eu` proxy for browser-side access. Range requests (HTTP 206) confirmed working.
- **Realization dimension:** vsw stores have shape [5, n_time, n_pts] — realization is always downloaded with the time chunk. 2t and sd have shape [1, n_time, n_pts] with an explicit (but always-0) realization coordinate; zarr-layer must supply `{selected: 0, type: 'index'}`.
