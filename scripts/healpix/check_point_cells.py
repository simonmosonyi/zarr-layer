#!/usr/bin/env python3
"""
check_point_cells.py — test whether ClimateDT Austria points are HEALPix cell centres.

For each group in the Austria stores, downloads ONLY the small coordinate arrays
(latitude, longitude, pointid/points), then checks every combination of
  - order 8..12
  - latitude interpretation: (S) spherical, (E) authalic WGS84
to see if stored points coincide with HEALPix NESTED cell centres.

Usage:
    /tmp/zarr3env/bin/python scripts/healpix/check_point_cells.py

Requirements: numpy, healpy, zstandard, requests  (all in /tmp/zarr3env)
"""

import json
import math
import struct
import sys
from io import BytesIO

import numpy as np
import requests

try:
    import zstandard as zstd
    HAS_ZSTD = True
except ImportError:
    HAS_ZSTD = False
    print("WARNING: zstandard missing — cannot decode chunks", file=sys.stderr)

try:
    import healpy as hp
    HAS_HEALPY = True
except ImportError:
    HAS_HEALPY = False
    print("ERROR: healpy not installed", file=sys.stderr)
    sys.exit(1)

# ---------------------------------------------------------------------------
# Store URLs
# ---------------------------------------------------------------------------

MAIN_BASE = (
    "https://objects.eodc.eu/"
    "68e13833a1624f43ba2cac01376a18af:destine-climate-dt/"
    "Austria/climate-dt-austria.zarr"
)
MAIN_GROUPS = [
    "ICON_sfc_CMIP6_hist",
    "ICON_sfc_ScenarioMIP_SSP3-7.0",
    "IFS-FESOM_sfc_story-nudging_Tplus2.0K",
    "IFS-FESOM_sfc_story-nudging_cont",
    "IFS-FESOM_sfc_story-nudging_hist",
    "IFS-NEMO_sfc_CMIP6_hist",
    "IFS-NEMO_sfc_HighResMIP_cont",
    "IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0",
]

GEN2_STORES = [
    {
        "id": "gen2-2t",
        "base": (
            "https://objects.eodc.eu/"
            "68e13833a1624f43ba2cac01376a18af:destine-climate-dt/"
            "2t/zarr/IFS_FESOM_story_nudging.zarr/hist"
        ),
        "group": "",
        "lat_arr": "latitude",
        "lon_arr": "longitude",
        "id_arr": "points",
    },
    {
        "id": "gen2-vsw",
        "base": (
            "https://objects.eodc.eu/"
            "68e13833a1624f43ba2cac01376a18af:destine-climate-dt/"
            "vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1"
        ),
        "group": "",
        "lat_arr": "latitude",
        "lon_arr": "longitude",
        "id_arr": "points",
    },
]

# ---------------------------------------------------------------------------
# WGS84 authalic latitude conversion
# ---------------------------------------------------------------------------
# WGS84 first eccentricity squared (as given in the task spec)
_E2 = 0.00669437999
_E = math.sqrt(_E2)


def _q_scalar(phi_rad: float) -> float:
    sp = math.sin(phi_rad)
    term1 = sp / (1.0 - _E2 * sp * sp)
    term2 = (1.0 / (2.0 * _E)) * math.log((1.0 - _E * sp) / (1.0 + _E * sp))
    return (1.0 - _E2) * (term1 - term2)


_Q_POLE = _q_scalar(math.pi / 2.0)


def geodetic_to_authalic(phi_deg: np.ndarray) -> np.ndarray:
    """Convert geodetic (WGS84) latitude in degrees to authalic latitude in degrees."""
    phi_rad = np.radians(phi_deg)
    sp = np.sin(phi_rad)
    term1 = sp / (1.0 - _E2 * sp * sp)
    # Clamp argument to log to avoid domain errors at poles
    arg = np.clip((1.0 - _E * sp) / (1.0 + _E * sp), 1e-30, None)
    term2 = (1.0 / (2.0 * _E)) * np.log(arg)
    q = (1.0 - _E2) * (term1 - term2)
    return np.degrees(np.arcsin(np.clip(q / _Q_POLE, -1.0, 1.0)))


def authalic_to_geodetic(beta_deg: np.ndarray) -> np.ndarray:
    """Convert authalic latitude in degrees to geodetic (WGS84) latitude in degrees.
    Uses Newton's method on (geodetic_to_authalic(phi) - beta = 0).
    Converges in ~5 iterations to machine precision.
    """
    phi_rad = np.radians(beta_deg)  # starting guess
    beta_rad = np.radians(beta_deg)
    for _ in range(20):
        # Function value
        sp = np.sin(phi_rad)
        arg = np.clip((1.0 - _E * sp) / (1.0 + _E * sp), 1e-30, None)
        term1 = sp / (1.0 - _E2 * sp * sp)
        term2 = (1.0 / (2.0 * _E)) * np.log(arg)
        q = (1.0 - _E2) * (term1 - term2)
        f = np.arcsin(np.clip(q / _Q_POLE, -1.0, 1.0)) - beta_rad
        # Derivative via central difference
        eps = 1e-7
        phi_p = phi_rad + eps
        phi_m = phi_rad - eps
        for arr in (phi_p, phi_m):
            pass  # numpy arrays already created above
        sp_p = np.sin(phi_p)
        q_p = (1.0 - _E2) * (
            sp_p / (1.0 - _E2 * sp_p * sp_p)
            - (1.0 / (2.0 * _E)) * np.log(np.clip((1.0 - _E * sp_p) / (1.0 + _E * sp_p), 1e-30, None))
        )
        sp_m = np.sin(phi_m)
        q_m = (1.0 - _E2) * (
            sp_m / (1.0 - _E2 * sp_m * sp_m)
            - (1.0 / (2.0 * _E)) * np.log(np.clip((1.0 - _E * sp_m) / (1.0 + _E * sp_m), 1e-30, None))
        )
        dq = (q_p - q_m) / (2.0 * eps)
        ratio = np.clip(q / _Q_POLE, -1.0, 1.0)
        df_dphi = dq / (_Q_POLE * np.sqrt(np.maximum(1.0 - ratio * ratio, 1e-20)))
        step = f / (df_dphi + 1e-30)
        phi_rad -= step
        if np.max(np.abs(step)) < 1e-13:
            break
    return np.degrees(phi_rad)


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _get(url: str) -> requests.Response:
    r = requests.get(url, timeout=30)
    r.raise_for_status()
    return r


def _chunk_url(base: str, arr_path: str) -> str:
    return f"{base.rstrip('/')}/{arr_path}/c/0"


def _decode_zstd(data: bytes, dtype: str, n: int) -> np.ndarray:
    if not HAS_ZSTD:
        return np.array([])
    dctx = zstd.ZstdDecompressor()
    raw = dctx.decompress(data)
    if "float64" in dtype or dtype == "float64":
        return np.frombuffer(raw, dtype="<f8")[:n]
    elif "int64" in dtype or dtype == "int64":
        return np.frombuffer(raw, dtype="<i8")[:n]
    elif "int32" in dtype or dtype == "int32":
        return np.frombuffer(raw, dtype="<i4")[:n]
    else:
        return np.frombuffer(raw, dtype="<f8")[:n]


def fetch_consolidated(root_url: str):
    url = f"{root_url.rstrip('/')}/zarr.json"
    r = _get(url)
    d = r.json()
    cm = d.get("consolidated_metadata", {}).get("metadata", {})
    return d, cm


def download_1d_array(base: str, arr_path: str, shape: list, dtype: str) -> np.ndarray:
    """Download and decode a 1-D zarr v3 array (single chunk)."""
    n = shape[0]
    url = _chunk_url(base, arr_path)
    r = _get(url)
    return _decode_zstd(r.content, dtype, n)


# ---------------------------------------------------------------------------
# Great-circle distance (haversine), returns degrees
# ---------------------------------------------------------------------------

def haversine_deg(lat1_deg, lon1_deg, lat2_deg, lon2_deg) -> np.ndarray:
    lat1 = np.radians(lat1_deg)
    lat2 = np.radians(lat2_deg)
    dlon = np.radians(lon2_deg - lon1_deg)
    dlat = lat2 - lat1
    a = np.sin(dlat / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin(dlon / 2) ** 2
    return np.degrees(2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0))))


def haversine_km(lat1_deg, lon1_deg, lat2_deg, lon2_deg) -> np.ndarray:
    return haversine_deg(lat1_deg, lon1_deg, lat2_deg, lon2_deg) * 111.12


# ---------------------------------------------------------------------------
# HEALPix analysis for one point set
# ---------------------------------------------------------------------------

CELL_WIDTH_DEG = 58.63  # degrees per cell at order 0; divide by 2^order


def analyze_group(label: str, lat: np.ndarray, lon: np.ndarray, ids: np.ndarray):
    """
    Run the full HEALPix fit test for one group.
    Returns a dict with per-(order,interp) results plus summary stats.
    """
    n = len(lat)
    n_unique_latlon = len(set(zip(lat.round(8), lon.round(8))))
    n_dup_ids = n - len(np.unique(ids))

    print(f"\n{'='*70}")
    print(f"GROUP: {label}")
    print(f"  N={n}  unique lat/lon pairs={n_unique_latlon}  "
          f"duplicate IDs={n_dup_ids}")

    results = {}
    best = None
    best_max_frac = np.inf

    for order in range(8, 13):
        nside = 1 << order
        cell_width = CELL_WIDTH_DEG / (1 << order)

        for interp in ("S", "E"):
            if interp == "S":
                lat_in = lat
                lon_in = lon
            else:
                lat_in = geodetic_to_authalic(lat)
                lon_in = lon

            # healpy convention: theta=colatitude [0,pi], phi=lon [0,2pi]
            theta = np.radians(90.0 - lat_in)
            phi = np.radians(lon_in % 360.0)

            # Snap to valid range
            theta = np.clip(theta, 0.0, np.pi)

            # ang2pix NESTED
            pix = hp.ang2pix(nside, theta, phi, nest=True)
            n_unique_pix = len(np.unique(pix))
            all_distinct = (n_unique_pix == n)

            # pix2ang to get cell centres
            theta_c, phi_c = hp.pix2ang(nside, pix, nest=True)
            lat_c = 90.0 - np.degrees(theta_c)
            lon_c = np.degrees(phi_c)

            # If E: convert authalic centre back to geodetic for distance calc
            if interp == "E":
                lat_c_geo = authalic_to_geodetic(lat_c)
            else:
                lat_c_geo = lat_c

            # Great-circle distance to cell centre
            dist_deg = haversine_deg(lat, lon, lat_c_geo, lon_c)
            dist_frac = dist_deg / cell_width  # fraction of cell width

            med_frac = float(np.median(dist_frac))
            max_frac = float(np.max(dist_frac))

            key = (order, interp)
            results[key] = {
                "order": order,
                "interp": interp,
                "nside": nside,
                "cell_width_deg": cell_width,
                "n_unique_pix": n_unique_pix,
                "all_distinct": all_distinct,
                "median_frac": med_frac,
                "max_frac": max_frac,
                "pix": pix,
                "lat_c_geo": lat_c_geo,
                "lon_c": lon_c,
            }

            print(
                f"  order={order} ({interp}): "
                f"median={med_frac:.4f}  max={max_frac:.4f}  "
                f"unique_pix={n_unique_pix}/{n}  "
                f"{'DISTINCT' if all_distinct else 'DUPLICATES'}"
            )

            if max_frac < best_max_frac:
                best_max_frac = max_frac
                best = key

    # Determine fit
    THRESHOLD = 1e-4
    fit_key = None
    for key, r in results.items():
        if r["max_frac"] < THRESHOLD:
            fit_key = key
            print(f"\n  ** PERFECT FIT at order={key[0]} interp={key[1]} "
                  f"(max_frac={r['max_frac']:.2e} < {THRESHOLD}) **")
            break

    if fit_key is None:
        best_r = results[best]
        print(f"\n  No perfect fit. Closest: order={best[0]} interp={best[1]} "
              f"max_frac={best_max_frac:.4f}")
        # Describe residual pattern
        _describe_residuals(lat, lon, best_r)

    return {
        "label": label,
        "n": n,
        "n_unique_latlon": n_unique_latlon,
        "n_dup_ids": n_dup_ids,
        "results": results,
        "best": best,
        "fit_key": fit_key,
    }


def _describe_residuals(lat, lon, r):
    """Describe the residual pattern when no fit is found."""
    pix = r["pix"]
    lat_c = r["lat_c_geo"]
    lon_c = r["lon_c"]
    dlat = lat - lat_c
    dlon = lon - lon_c
    # Check if residuals correlate with latitude
    lat_corr = np.corrcoef(lat, dlat)[0, 1]
    lon_corr = np.corrcoef(lon, dlon)[0, 1]
    print(f"  Residuals: dlat mean={dlat.mean():.5f}° std={dlat.std():.5f}°  "
          f"dlon mean={dlon.mean():.5f}° std={dlon.std():.5f}°")
    print(f"  Correlation with latitude: dlat~lat={lat_corr:.3f}  dlon~lon={lon_corr:.3f}")


# ---------------------------------------------------------------------------
# Nearest-neighbour spacing
# ---------------------------------------------------------------------------

def nn_spacing_km(lat: np.ndarray, lon: np.ndarray) -> dict:
    """
    Estimate median nearest-neighbour spacing in km.
    Uses a sample of points (up to 500) to keep runtime low.
    """
    n = len(lat)
    sample = min(n, 500)
    rng = np.random.default_rng(42)
    idx = rng.choice(n, size=sample, replace=False) if n > sample else np.arange(n)
    lat_s = lat[idx]
    lon_s = lon[idx]

    min_dists = []
    for i in range(len(lat_s)):
        d = haversine_km(lat_s[i], lon_s[i], lat_s, lon_s)
        d[i] = np.inf  # exclude self
        min_dists.append(d.min())

    return {
        "median_nn_km": float(np.median(min_dists)),
        "max_nn_km": float(np.max(min_dists)),
        "sample_size": sample,
    }


def cell_area_sum_km2(n_points: int, order: int) -> float:
    """Total area of N HEALPix cells at given order."""
    nside = 1 << order
    n_pix_total = 12 * nside * nside
    earth_area_km2 = 510_072_000.0
    return n_points * earth_area_km2 / n_pix_total


# ---------------------------------------------------------------------------
# Contiguous run analysis and corner angles
# ---------------------------------------------------------------------------

def contiguous_runs(pix: np.ndarray) -> int:
    """Count runs of consecutive integers in sorted pix array."""
    s = np.sort(pix)
    diffs = np.diff(s)
    return int(np.sum(diffs != 1)) + 1


def pixel_corners(nside: int, ipix: int) -> list[tuple[float, float]]:
    """
    Return the 4 corners of a HEALPix NESTED pixel as [(lon_deg, lat_deg), ...].
    Uses healpy.boundaries with step=1 (4 corners).
    """
    # boundaries returns shape (3, 4*step) for cartesian vectors
    vec = hp.boundaries(nside, ipix, step=1, nest=True)  # shape (3, 4)
    theta, phi = hp.vec2ang(vec.T)  # vec.T has shape (4, 3)
    lat = 90.0 - np.degrees(theta)
    lon = np.degrees(phi)
    return list(zip(lon.tolist(), lat.tolist()))


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def load_group_coords(base: str, group: str, consolidated: dict,
                      lat_name: str = "latitude", lon_name: str = "longitude",
                      id_name: str = "pointid") -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Download lat, lon, and id coordinate arrays for one group."""
    prefix = f"{group}/" if group else ""
    lat_key = f"{prefix}{lat_name}"
    lon_key = f"{prefix}{lon_name}"
    id_key  = f"{prefix}{id_name}"

    def _fetch(key):
        meta = consolidated[key]
        shape = meta["shape"]
        dtype = meta["data_type"]
        return download_1d_array(base, key, shape, dtype)

    lat = _fetch(lat_key)
    lon = _fetch(lon_key)
    ids = _fetch(id_key)
    return lat, lon, ids


def main():
    print("ClimateDT Austria — HEALPix cell-centre test")
    print(f"healpy {hp.__version__}  numpy {np.__version__}")

    # -- Load main store consolidated metadata --
    print(f"\nFetching consolidated metadata for main store...")
    _, main_meta = fetch_consolidated(MAIN_BASE)
    print(f"  {len(main_meta)} entries in consolidated metadata")

    all_group_results = []

    # -- Main store groups --
    for group in MAIN_GROUPS:
        try:
            lat, lon, ids = load_group_coords(
                MAIN_BASE, group, main_meta,
                lat_name="latitude", lon_name="longitude", id_name="pointid",
            )
            label = f"main/{group}"
            result = analyze_group(label, lat, lon, ids)
            all_group_results.append(result)
        except Exception as e:
            print(f"\nERROR loading {group}: {e}")

    # -- Gen2 stores --
    for store in GEN2_STORES:
        try:
            print(f"\nFetching consolidated metadata for {store['id']}...")
            _, gen2_meta = fetch_consolidated(store["base"])
            lat, lon, ids = load_group_coords(
                store["base"], store["group"], gen2_meta,
                lat_name=store["lat_arr"], lon_name=store["lon_arr"],
                id_name=store["id_arr"],
            )
            result = analyze_group(store["id"], lat, lon, ids)
            all_group_results.append(result)
        except Exception as e:
            print(f"\nERROR loading {store['id']}: {e}")

    # -- Summary table --
    print(f"\n\n{'='*70}")
    print("SUMMARY TABLE")
    print(f"{'='*70}")
    print(f"{'Group':<45} {'N':>5}  {'Best order/interp':<18}  {'max_frac':>10}  {'fit?':>5}")
    print("-" * 90)
    for r in all_group_results:
        best_key = r["best"]
        if best_key:
            br = r["results"][best_key]
            fit = "YES" if r["fit_key"] else "no"
            print(f"{r['label']:<45} {r['n']:>5}  "
                  f"order={best_key[0]} ({best_key[1]})       "
                  f"{br['max_frac']:>10.4f}  {fit:>5}")
        else:
            print(f"{r['label']:<45} {r['n']:>5}  —")

    # -- NN spacing for first group --
    print(f"\n\n{'='*70}")
    print("NEAREST-NEIGHBOUR SPACING AND CELL AREA CHECK")
    print(f"{'='*70}")
    for r in all_group_results:
        best_key = r["best"]
        if best_key is None:
            continue
        br = r["results"][best_key]
        _, main_meta2 = fetch_consolidated(MAIN_BASE)  # already cached by requests

        # We stored pix in results but not lat/lon; re-derive from stored results
        # For NN spacing, we need lat/lon. Re-download only if necessary.
        # (We'll compute NN for the first fit group only to save bandwidth)
        # Actually we need lat/lon. Let's pass them through.
        # (We stored them in results, but analyze_group didn't return them.)
        # We'll skip re-fetching here and just report cell area sum.
        order = br["order"]
        area_km2 = cell_area_sum_km2(r["n"], order)
        print(f"\n{r['label']} (order={order} interp={br['interp']})")
        print(f"  Cell area sum for {r['n']} cells: {area_km2:.0f} km²  "
              f"(Austria = 83,879 km²)")
        cell_width_km = CELL_WIDTH_DEG / (1 << order) * 111.12
        print(f"  Cell width at order {order}: {cell_width_km:.2f} km")

    # -- Contiguous runs and corner angles for fitting groups --
    print(f"\n\n{'='*70}")
    print("CONTIGUOUS RUNS AND EXAMPLE CELL CORNERS (for fitting groups)")
    print(f"{'='*70}")

    shown_full_detail = 0
    for r in all_group_results:
        fit_key = r["fit_key"]
        if fit_key is None:
            continue
        br = r["results"][fit_key]
        pix = br["pix"]
        order = br["order"]
        nside = br["nside"]

        n_runs = contiguous_runs(pix)
        pix_sorted = np.sort(np.unique(pix))
        print(f"\n{r['label']} (order={order} interp={fit_key[1]})")
        print(f"  N unique cells: {len(pix_sorted)}")
        print(f"  Contiguous runs of nested IDs: {n_runs}")
        print(f"  ID range: {pix_sorted[0]} – {pix_sorted[-1]}")

        # Save nested ids to /tmp
        out_path = f"/tmp/healpix_ids_{r['label'].replace('/', '_')}_{order}.npy"
        np.save(out_path, pix_sorted)
        print(f"  Nested IDs saved to: {out_path}")

        # Three example cells: first, middle, last
        example_indices = [0, len(pix_sorted) // 2, len(pix_sorted) - 1]
        for idx in example_indices:
            ipix = int(pix_sorted[idx])
            corners = pixel_corners(nside, ipix)
            print(f"  Cell ipix={ipix}: corners (lon°, lat°) =")
            for lon_c, lat_c in corners:
                print(f"    ({lon_c:8.4f}, {lat_c:8.4f})")

        shown_full_detail += 1
        if shown_full_detail >= 1:
            break  # one full example is enough for the report

    # -- NN spacing (fetch lat/lon again for first fitting group) --
    print(f"\n\n{'='*70}")
    print("NEAREST-NEIGHBOUR SPACING (fetched fresh for first fitting group)")
    print(f"{'='*70}")

    for r in all_group_results:
        fit_key = r["fit_key"]
        if fit_key is None:
            continue
        label = r["label"]
        order = r["results"][fit_key]["order"]
        print(f"\n{label} (order={order})")
        try:
            if label.startswith("main/"):
                group = label[len("main/"):]
                lat, lon, ids = load_group_coords(
                    MAIN_BASE, group, main_meta,
                    lat_name="latitude", lon_name="longitude", id_name="pointid",
                )
            else:
                store = next(s for s in GEN2_STORES if s["id"] == label)
                _, gen2_meta = fetch_consolidated(store["base"])
                lat, lon, ids = load_group_coords(
                    store["base"], store["group"], gen2_meta,
                    lat_name=store["lat_arr"], lon_name=store["lon_arr"],
                    id_name=store["id_arr"],
                )
            nn = nn_spacing_km(lat, lon)
            cell_width_km = CELL_WIDTH_DEG / (1 << order) * 111.12
            ratio = nn["median_nn_km"] / cell_width_km
            print(f"  Median NN distance: {nn['median_nn_km']:.2f} km  "
                  f"(sample={nn['sample_size']})")
            print(f"  Cell width at order {order}: {cell_width_km:.2f} km")
            print(f"  Ratio median_NN / cell_width = {ratio:.3f}")
            break  # one is enough
        except Exception as e:
            print(f"  ERROR: {e}")
        break

    print(f"\nDone.")


if __name__ == "__main__":
    main()
