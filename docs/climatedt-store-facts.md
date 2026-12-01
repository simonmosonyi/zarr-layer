# DestinE Climate DT — store facts

Inspection date: 2026-12-01.
All numbers VERIFIED from live HTTP fetches. No auth required (public bucket).
Full machine-readable output: `docs/climatedt-store-facts.json`.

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
Gen1 Austria stores (IFS-NEMO/ICON main group) have chunk sizes of 24–60 MB per time step
and are not map-ready without rechunking; excluded from this inspection.

### Array layouts

| Store ID | Variable shape | Chunk shape | n_points | n_realizations | n_time |
|---|---|---|---|---|---|
| gen2-2t-hist | [1, 3499, 517] | [1, 3499, 517] | 517 | 1 | 3499 |
| gen2-vsw-hist-1 | [5, 3499, 517] | [5, 3499, 517] | 517 | 5 | 3499 |
| gen2-vsw-cont-1 | [5, 3499, 517] | [5, 3499, 517] | 517 | 5 | 3499 |
| gen2-vsw-Tplus2-1 | [5, 3499, 517] | [5, 3499, 517] | 517 | 5 | 3499 |
| vsw-IFS-NEMO-hist-1 | [9131, 2067] | [9131, 2067] | 2067 | — | 9131 |
| vsw-IFS-FESOM-hist-1 | [9131, 2067] | [9131, 2067] | 2067 | — | 9131 |
| vsw-ICON-hist-1 | [9131, 2067] | [9131, 2067] | 2067 | — | 9131 |

**All variables are float64 (little-endian). No scale_factor/add_offset. FillValue = NaN.**

### Time axes

| Group | time units | n_time | Implied date range |
|---|---|---|---|
| story-nudging (all scenarios) | `days since 2017-01-01T12:00:00` proleptic_gregorian | 3499 | 2017-01-01 → 2026-07-19 (~9.6 years, daily) |
| IFS-NEMO / IFS-FESOM / ICON hist | `days since 1990-01-01T12:00:00` proleptic_gregorian | 9131 | 1990-01-01 → 2014-12-31 (25 years, daily) |

SSP3-7.0 stores not inspected individually but description says "2015–2100" range.

### HEALPix order — VERIFIED

| Group | n_points | HEALPix order | nside | Resolution | max round-trip deviation |
|---|---|---|---|---|---|
| IFS-FESOM-story-nudging (all scenarios) | 517 | **9** | 512 | ~12.7 km | 6.7 × 10⁻¹³ ° |
| IFS-NEMO hist | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° |
| IFS-FESOM hist (ScenarioMIP) | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° |
| ICON hist | 2067 | **10** | 1024 | ~6.4 km | 6.8 × 10⁻¹³ ° |

Verification method: `healpy.ang2pix(nside, θ, φ, nest=True)` → `pix2ang` round-trip;
deviation < 10⁻¹² ° confirms order. NESTED encoding in all cases.

### Chunk sizes and download cost (per selector change)

| Store ID | n_chunks per time step | Compressed chunk size | Download per step |
|---|---|---|---|
| gen2-2t-hist | **1** (all points, all time in one chunk) | 172 KB | **172 KB** |
| gen2-vsw-hist-1 | **1** (5 real × 3499 time × 517 pts) | 956 KB | **956 KB** ¹ |
| gen2-vsw-cont-1 | **1** | 958 KB | **958 KB** ¹ |
| gen2-vsw-Tplus2-1 | **1** | 947 KB | **947 KB** ¹ |
| vsw-IFS-NEMO-hist-1 | **1** (all time × all pts in one chunk) | 748 KB | **748 KB** ² |
| vsw-IFS-FESOM-hist-1 | **1** | 754 KB | **754 KB** ² |
| vsw-ICON-hist-1 | **1** | 496 KB | **496 KB** ² |

¹ Gen2 vsw chunk spans all 5 realizations × all 3499 time steps × 517 points.
  Each store/level combination downloads as a single ~1 MB blob regardless of which
  time step or realization the user selects. The full chunk is decoded in-memory and
  the relevant slice is extracted. Acceptable for this data volume.

² ScenarioMIP hist stores have no realization dimension.
  Similarly one chunk holds all 9131 time steps × 2067 points per level.

### VSW value ranges (from first chunk)

| Store | min (m³/m³) | max (m³/m³) | mean (m³/m³) | n_NaN |
|---|---|---|---|---|
| gen2-vsw-hist-1 | 0.097 | 0.730 | 0.348 | 0 |
| gen2-vsw-cont-1 | 0.094 | 0.681 | 0.347 | 0 |
| gen2-vsw-Tplus2-1 | 0.121 | 0.741 | 0.352 | 0 |
| vsw-IFS-NEMO-hist-1 | 0.044 | 0.607 | 0.375 | 0 |
| vsw-IFS-FESOM-hist-1 | 0.039 | 0.606 | 0.356 | 0 |
| vsw-ICON-hist-1 | 0.024 | 0.461 | 0.299 | 0 |

Reasonable VSW values for Austria (soil volumetric water content 0–0.75 m³/m³, no NaN).
Suggested colormap range for zarr-stores.yml: `clim: [0.05, 0.65]`.

---

## Render-readiness summary

| Group | Chunk size | Render-ready? | Notes |
|---|---|---|---|
| IFS-FESOM-story-nudging (all scenarios, all levels) | ≤ 1 MB | **Yes** | Order 9, 517 pts, single-chunk download |
| IFS-NEMO / IFS-FESOM / ICON hist (level 1–3) | ≤ 750 KB | **Yes** | Order 10, 2067 pts, single-chunk download |
| IFS-NEMO / ICON ScenarioMIP SSP3-7.0 | not inspected | Likely yes | Same store structure; inspect separately |
| Gen1 main Austria store (old zarr format) | 24–60 MB/step | **No** | Not map-ready without rechunking |
| snowDepth store | N/A | **No** | Returns 404 |

---

## CORS and proxy

`objects.eodc.eu` returns no `Access-Control-Allow-Origin` header. All browser-side reads
must go through the `/objects-eodc` → `https://objects.eodc.eu` proxy.
Range requests are supported (`Accept-Ranges: bytes`, HTTP 206).

Bucket path contains a colon (`68e13833a1624f43ba2cac01376a18af:destine-climate-dt`).
Colons are valid in URL path segments (RFC 3986 §3.3) and pass through the proxy unchanged.

---

## Notes for zarr-stores.yml

- All story-nudging stores share the same 517-point lat/lon grid (order 9).
- All ScenarioMIP stores (IFS-NEMO, IFS-FESOM, ICON) share the same 2067-point grid (order 10).
- Level (1/2/3) = soil layer; they are separate store URLs, not an extra_selector.
- Realization dimension is present only in story-nudging vsw stores (n=5); absent in 2t and all ScenarioMIP stores.
- `index_time_selector: true` is implied by `healpix_cells` being set; no need to set it explicitly.
- For `extra_selector` on the realization axis, use `index_selector: true` so zarr-layer passes `{selected: i, type: 'index'}` instead of a coordinate value lookup.
- Suggested `time_steps_per_day: 1` for daily stores; `time_start` = epoch string from time units.
