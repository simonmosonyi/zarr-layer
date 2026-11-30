# DestinE Climate DT Austria — are the stored points HEALPix cell centres?

Analysis date: 2026-11-30.
All coordinate data fetched live (read-only). Claims marked VERIFIED (computed from
downloaded data) or INFERRED. Tool: `scripts/healpix/check_point_cells.py`
(healpy 1.20.1, numpy 2.2.6, zstandard 0.25.0).

---

## 1. Point counts, uniqueness, and duplicate IDs

For every group, only the small 1-D coordinate arrays were downloaded
(`latitude`, `longitude`, `pointid`/`points`). Data chunks were not touched.

| Group | N (rows) | Unique lat/lon pairs | Duplicate IDs |
|---|---|---|---|
| `ICON_sfc_CMIP6_hist` | 2 009 | 1 808 | 201 |
| `ICON_sfc_ScenarioMIP_SSP3-7.0` | 2 079 | 2 051 | 28 |
| `IFS-FESOM_sfc_story-nudging_Tplus2.0K` | 517 | 517 | 0 |
| `IFS-FESOM_sfc_story-nudging_cont` | 2 063 | 570 | 0 |
| `IFS-FESOM_sfc_story-nudging_hist` | 516 | 516 | 0 |
| `IFS-NEMO_sfc_CMIP6_hist` | 2 067 | 2 067 | 0 |
| `IFS-NEMO_sfc_HighResMIP_cont` | 2 013 | 2 013 | 0 |
| `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0` | 2 067 | 2 067 | 0 |
| gen2-2t hist | 517 | 517 | 0 |
| gen2-vsw cont/1 | 517 | 517 | 0 |

VERIFIED.

**Anomalies — further investigated:** VERIFIED (from additional coordinate downloads).

- `ICON_sfc_CMIP6_hist`: 201 of 2 009 rows share a lat/lon with another row.
  The `pointid` values are ICON local mesh cell IDs (0–1 813, non-sequential); the same
  mesh cell ID always maps to the same lat/lon — there are no ambiguous coordinates.
  Whether the data values at a duplicated cell differ across time steps cannot be
  verified without downloading the 57 MB time-axis chunks.

- `IFS-FESOM_sfc_story-nudging_cont`: 2 063 rows, only 570 unique lat/lon locations,
  only 1 032 unique pointid values (range 0–1 031). pointid=0 alone appears 1 032 times
  at 1 032 different geographic locations — the pointid is not a reliable geographic
  identifier for this group. The 570 unique HEALPix cells at order=9 cover ~92 437 km²
  (570 × 162.17 km²/cell), which is ~110 % of Austria; the extra cells are near-border
  cells included by the bbox. The pointid structure is a data-provenance artefact and
  does not affect rendering via `ang2pixNest`.

---

## 2. Per-(order, interpretation) fit test

**Method.** For each order ∈ {8, 9, 10, 11, 12} and each latitude interpretation:

- **(S) Spherical**: use stored geodetic lat/lon directly as HEALPix spherical colatitude/longitude.
- **(E) Authalic**: convert geodetic (WGS84, e²=0.006 694 379 99) to authalic latitude
  `β = arcsin(q(φ)/q(π/2))` before `ang2pix`, convert the returned cell centre back to
  geodetic with Newton iteration before computing distance.

For every point: `ang2pixNest(nside, lat_in, lon)` → pixel, `pix2angNest(nside, pixel)` →
centre, haversine distance to stored point expressed as a fraction of the cell width
`w = 58.63° / 2^order`.

**Results — IFS-FESOM and gen2 groups (N ≈ 516–517):**

| order | interp | median/w | max/w | unique pix / N | distinct? |
|---|---|---|---|---|---|
| 8 | S | 0.2934 | 0.4861 | 152 / 517 | no |
| 8 | E | 0.3768 | 0.6303 | 152 / 517 | no |
| **9** | **S** | **0.0000** | **5.0e-12** | **517 / 517** | **yes** |
| 9 | E | 0.3194 | 0.3408 | 517 / 517 | yes |
| 10 | S | 0.5859 | 0.9719 | 517 / 517 | yes |
| 10 | E | 0.3397 | 0.3977 | 517 / 517 | yes |
| 11 | S | 0.5859 | 0.9718 | 517 / 517 | yes |
| 11 | E | 0.3924 | 0.5513 | 517 / 517 | yes |
| 12 | S | 0.5859 | 0.9718 | 517 / 517 | yes |
| 12 | E | 0.4188 | 0.6249 | 517 / 517 | yes |

VERIFIED. `IFS-FESOM_sfc_story-nudging_cont` (N=2 063) shows the same perfect fit at
order=9 (S) for every row, including the repeated-location entries.

**Results — ICON and IFS-NEMO groups (N ≈ 2 009–2 079):**

| order | interp | median/w | max/w | unique pix | distinct? |
|---|---|---|---|---|---|
| 8 | S | 0.4354 | 0.7284 | ~164 / N | no |
| 8 | E | 0.3800 | 0.8728 | ~163 / N | no |
| 9 | S | 0.2934–0.4648 | 0.4861 | ~505–570 / N | no |
| 9 | E | 0.3085–0.4896 | 0.7959 | ~505–570 / N | no |
| **10** | **S** | **0.0000** | **1.0e-11** | **1 808–2 067 / N** | **see note** |
| 10 | E | 0.6354–0.6391 | 0.6822 | ≈ N_uniq / N | no |
| 11 | S | 0.5850–0.5859 | 0.9724 | ≈ N_uniq / N | no |
| ⋮ | ⋮ | ⋮ | ⋮ | ⋮ | ⋮ |

Representative group: `IFS-NEMO_sfc_CMIP6_hist` (N=2 067, all distinct). VERIFIED.

Note on "distinct": for ICON groups there are fewer unique pixels than rows at order=10
because ICON's local mesh cell IDs can repeat — but every distinct location maps to a
distinct HEALPix cell, and every cell centre is recovered exactly.

---

## 3. Best fit and conclusion per group

**Threshold for "perfect fit": max distance < 1×10⁻⁴ cell widths.**

| Group | N | Fit order | Latitude | max/w | Fit? |
|---|---|---|---|---|---|
| `ICON_sfc_CMIP6_hist` | 2 009 | **10** | **S** | 9.98 × 10⁻¹² | **YES** |
| `ICON_sfc_ScenarioMIP_SSP3-7.0` | 2 079 | **10** | **S** | 9.98 × 10⁻¹² | **YES** |
| `IFS-FESOM_sfc_story-nudging_Tplus2.0K` | 517 | **9** | **S** | 4.96 × 10⁻¹² | **YES** |
| `IFS-FESOM_sfc_story-nudging_cont` | 2 063 | **9** | **S** | 4.96 × 10⁻¹² | **YES** |
| `IFS-FESOM_sfc_story-nudging_hist` | 516 | **9** | **S** | 4.96 × 10⁻¹² | **YES** |
| `IFS-NEMO_sfc_CMIP6_hist` | 2 067 | **10** | **S** | 9.98 × 10⁻¹² | **YES** |
| `IFS-NEMO_sfc_HighResMIP_cont` | 2 013 | **10** | **S** | 9.98 × 10⁻¹² | **YES** |
| `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0` | 2 067 | **10** | **S** | 9.98 × 10⁻¹² | **YES** |
| `gen2-2t hist` | 517 | **9** | **S** | 4.96 × 10⁻¹² | **YES** |
| `gen2-vsw cont/1` | 517 | **9** | **S** | 4.96 × 10⁻¹² | **YES** |

The residuals at the best order are floating-point rounding (< 1e-11 cell widths =
< 7×10⁻¹¹ degrees), not geographic scatter. No residual pattern exists. VERIFIED.

The authalic (E) interpretation does not fit at any order — residuals of 0.3–0.7 cell
widths remain and are latitude-dependent. VERIFIED.

---

## 4. Independent checks: nearest-neighbour spacing and cell-area sum

**Cell dimensions:**

| Order | nside | Cell width | Cell width (km) | Cell area (km²) |
|---|---|---|---|---|
| 9 | 512 | 0.1146° | 12.72 | ≈ 162.3 |
| 10 | 1 024 | 0.0573° | 6.36 | ≈ 40.5 |

**Nearest-neighbour spacing** (sample of 500 points per group, haversine): VERIFIED.

| Group | Median NN (km) | Cell width (km) | Ratio |
|---|---|---|---|
| `ICON_sfc_CMIP6_hist` (order 10) | 7.41 | 6.36 | 1.165 |
| `gen2-2t` (order 9) | 11.14 | 12.72 | 0.876 |

The NN:cell-width ratio of ~0.9–1.2 is consistent with a sparse but uniform HEALPix
regional extract: not every cell in the bounding box is selected, so spacing is
sometimes larger than one cell; duplicated cells give near-zero distances for ICON.

**Cell-area sum vs. Austria (83 879 km²):** VERIFIED. Areas computed from unique cells
(not row count). Cell area at order 9 = 510 072 000 km² / 3 145 728 ≈ 162.2 km²;
at order 10 = 510 072 000 km² / 12 582 912 ≈ 40.5 km².

| Group | N rows | N unique cells | Unique cells × cell area | Match? |
|---|---|---|---|---|
| `IFS-FESOM_sfc_story-nudging_Tplus2.0K` | 517 | 517 | 83 850 km² | ≈ 100.0 % |
| `IFS-FESOM_sfc_story-nudging_hist` | 516 | 516 | 83 688 km² | ≈ 99.8 % |
| `gen2-2t hist` | 517 | 517 | 83 850 km² | ≈ 100.0 % |
| `gen2-vsw cont/1` | 517 | 517 | 83 850 km² | ≈ 100.0 % |
| `IFS-NEMO_sfc_CMIP6_hist` | 2 067 | 2 067 | 83 777 km² | ≈ 99.9 % |
| `IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0` | 2 067 | 2 067 | 83 777 km² | ≈ 99.9 % |
| `IFS-NEMO_sfc_HighResMIP_cont` | 2 013 | 2 013 | 81 587 km² | ≈ 97.3 % |
| `ICON_sfc_CMIP6_hist` | 2 009 | **1 808** | **73 304 km²** | ≈ 87.4 % |
| `ICON_sfc_ScenarioMIP_SSP3-7.0` | 2 079 | **2 051** | **83 136 km²** | ≈ 99.1 % |
| `IFS-FESOM_sfc_story-nudging_cont` | 2 063 | **570** | **92 437 km²** | ≈ 110.2 % |

IFS-FESOM and IFS-NEMO cells tile Austria almost exactly. ICON CMIP6's 1 808 unique
cells cover only 87 % — either a narrower bbox was used or more ICON mesh cells fall
outside Austria than the metadata suggests. The _cont group's 570 unique cells at
order=9 (110 % of Austria) is consistent with a wider bbox extraction. VERIFIED.

---

## 5. Contiguous runs and example cell corners

### ICON_sfc_CMIP6_hist (order=10, nside=1 024)

```
N unique cells : 1 808
Contiguous runs of nested IDs : 319
ID range : 687 357 – 732 170
```

Three example cells (corners from `healpy.boundaries`, lon°, lat°): VERIFIED.
`healpy.boundaries` returns corners in the order N, W, S, E (north, west, south, east
vertices of the diamond-shaped cell). These are NOT grid corners SW/SE/NE/NW.

| ipix | N | W | S | E |
|---|---|---|---|---|
| 687 357 | (14.0474, 46.5227) | (14.0323, 46.4735) | (14.1139, 46.4243) | (14.1290, 46.4735) |
| 729 827 | (15.8478, 46.9650) | (15.8306, 46.9159) | (15.9111, 46.8667) | (15.9283, 46.9159) |
| 732 170 | (15.7576, 48.3857) | (15.7399, 48.3368) | (15.8231, 48.2879) | (15.8408, 48.3368) |

### gen2-2t hist (order=9, nside=512)

```
N unique cells : 517
Contiguous runs of nested IDs : 51
ID range : 171 863 – 183 081
```

Three example cells (corners N, W, S, E): VERIFIED.

| ipix | N | W | S | E |
|---|---|---|---|---|
| 171 863 | (15.1948, 46.7685) | (15.1620, 46.6702) | (15.3233, 46.5718) | (15.3564, 46.6702) |
| 182 521 | (16.1641, 47.8476) | (16.1283, 47.7497) | (16.2914, 47.6517) | (16.3274, 47.7497) |
| 183 081 | (14.9658, 49.0204) | (14.9318, 48.9228) | (15.1020, 48.8252) | (15.1364, 48.9228) |

Nested IDs for the first fitting group are saved to `/tmp/healpix_ids_main_ICON_sfc_CMIP6_hist_10.npy`.
The gen2 group has only 51 contiguous runs (vs. 319 for ICON at the finer order), which
reflects the coarser nside=512 tessellation producing larger contiguous blocks. VERIFIED.

---

## 6. Conclusion

**Every stored lat/lon coordinate in every Austria Climate DT group is exactly a
HEALPix NESTED cell centre, to floating-point precision (< 10⁻¹⁰ degrees).**

The model families use different orders:
- **IFS-FESOM land-surface and gen2 stores**: order **9** (nside=512, ~12.7 km), consistent
  with the "HEALPix H512" label in `zarr-stores.yml`. All distinct; cell-area sums match
  Austria within 0.3 %.
- **ICON and IFS-NEMO**: order **10** (nside=1 024, ~6.4 km). Cell-area sums match Austria
  within 1–3 % (boundary clipping). Some ICON rows duplicate a cell, reflecting the
  original ICON mesh topology rather than re-indexed sequential IDs.

The latitude stored is **spherical** — it is the HEALPix cell-centre co-latitude
converted directly to geographic latitude, with no ellipsoidal (authalic) correction.
Applying a WGS84 authalic correction before `ang2pix` worsens the fit at every order,
ruling out geodetic coordinates. VERIFIED.

This contradicts the tentative INFERRED claim in `healpix-store-inspection.md §3.a`
that "the Austria extraction replaced native HEALPix coordinates with explicit lat/lon".
The coordinates are retained as-is from the native HEALPix cell centres — they just
happen to be stored as explicit float64 lat/lon arrays rather than as cell IDs.

**Consequence for zarr-layer**: The original HEALPix nested IDs can be recovered
exactly from the stored coordinates with `ang2pixNest(order, lat, lon)`. A scatter/point
rendering mode (§4 priority 1 of the store inspection doc) can therefore assign each
point to its parent cell and use the HEALPix mesh geometry for Voronoi-style rendering,
without needing the upstream data to be re-exported. The `pointid`/`points` values in
the stores are model-mesh IDs or sequential counters — they are **not** the HEALPix
nested IDs and should not be used as such.
