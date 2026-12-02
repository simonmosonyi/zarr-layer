#!/usr/bin/env python3
"""
inspect_climatedt_stores_v2.py — extended inspection of all remaining DestinE Climate DT
Generation 2 stores. Extends docs/climatedt-store-facts.json with new measurements.

Coverage (new + fully-measured):
  climatedt-vsw:
    IFS-FESOM-story-nudging hist/2, hist/3, cont/1-3, Tplus2.0K/1-3
    IFS-NEMO            hist/2-3, SSP3-7.0/1-3
    IFS-FESOM           hist/2-3, SSP3-7.0/1-3
    ICON                hist/2-3, SSP3-7.0/1-3
  already-in-v2 but missing seasonal stats:
    gen2-2t-hist, vsw-sn-hist-1, vsw-IFS-NEMO/FESOM/ICON-hist-1
  climatedt-austria Gen2:
    2t cont, 2t Tplus2.0K, sd hist

Usage:
    /tmp/zarr3env/bin/python scripts/healpix/inspect_climatedt_stores_v2.py
Run from zarr-layer repo root. Budget: ≤120 MB total downloads.
"""

import datetime, json, math, os, sys
from io import BytesIO

import healpy as hp
import numpy as np
import requests
import zstandard as zstd

BASE = "https://objects.eodc.eu/68e13833a1624f43ba2cac01376a18af:destine-climate-dt"
SN_VSW = f"{BASE}/vsw/zarr/IFS_FESOM_story_nudging.zarr"
SN_2T  = f"{BASE}/2t/zarr/IFS_FESOM_story_nudging.zarr"
SN_SD  = f"{BASE}/sd/zarr/IFS_FESOM_story_nudging.zarr"
NEMO   = f"{BASE}/vsw/zarr/IFS-NEMO.zarr"
FESOM  = f"{BASE}/vsw/zarr/IFS-FESOM.zarr"
ICON   = f"{BASE}/vsw/zarr/ICON2.zarr"

# (id, url, variable, n_seasonal_chunks, comparison_group)
# n_seasonal_chunks: 8 for level-1, 4 for levels 2+3
TARGETS = [
    # Story-nudging VSW
    ("vsw-sn-hist-1",   SN_VSW+"/hist/1",      "vsw", 8, ("sn",    "hist",   1)),
    ("vsw-sn-hist-2",   SN_VSW+"/hist/2",      "vsw", 4, ("sn",    "hist",   2)),
    ("vsw-sn-hist-3",   SN_VSW+"/hist/3",      "vsw", 4, ("sn",    "hist",   3)),
    ("vsw-sn-cont-1",   SN_VSW+"/cont/1",      "vsw", 8, ("sn",    "cont",   1)),
    ("vsw-sn-cont-2",   SN_VSW+"/cont/2",      "vsw", 4, ("sn",    "cont",   2)),
    ("vsw-sn-cont-3",   SN_VSW+"/cont/3",      "vsw", 4, ("sn",    "cont",   3)),
    ("vsw-sn-Tplus2-1", SN_VSW+"/Tplus2.0K/1", "vsw", 8, ("sn",    "Tplus2", 1)),
    ("vsw-sn-Tplus2-2", SN_VSW+"/Tplus2.0K/2", "vsw", 4, ("sn",    "Tplus2", 2)),
    ("vsw-sn-Tplus2-3", SN_VSW+"/Tplus2.0K/3", "vsw", 4, ("sn",    "Tplus2", 3)),
    # Story-nudging 2t (surface, no soil level suffix)
    ("2t-sn-hist",      SN_2T+"/hist",         "2t",  8, ("sn-2t", "hist",   None)),
    ("2t-sn-cont",      SN_2T+"/cont",         "2t",  8, ("sn-2t", "cont",   None)),
    ("2t-sn-Tplus2",    SN_2T+"/Tplus2.0K",    "2t",  8, ("sn-2t", "Tplus2", None)),
    # Story-nudging sd
    ("sd-sn-hist",      SN_SD+"/hist",         "sd",  8, ("sn-sd", "hist",   None)),
    # IFS-NEMO historical + SSP3-7.0
    ("vsw-nemo-hist-1", NEMO+"/hist/1",        "vsw", 8, ("nemo",  "hist",   1)),
    ("vsw-nemo-hist-2", NEMO+"/hist/2",        "vsw", 4, ("nemo",  "hist",   2)),
    ("vsw-nemo-hist-3", NEMO+"/hist/3",        "vsw", 4, ("nemo",  "hist",   3)),
    ("vsw-nemo-ssp3-1", NEMO+"/SSP3-7.0/1",   "vsw", 8, ("nemo",  "ssp3",   1)),
    ("vsw-nemo-ssp3-2", NEMO+"/SSP3-7.0/2",   "vsw", 4, ("nemo",  "ssp3",   2)),
    ("vsw-nemo-ssp3-3", NEMO+"/SSP3-7.0/3",   "vsw", 4, ("nemo",  "ssp3",   3)),
    # IFS-FESOM historical + SSP3-7.0
    ("vsw-fesom-hist-1",FESOM+"/hist/1",       "vsw", 8, ("fesom", "hist",   1)),
    ("vsw-fesom-hist-2",FESOM+"/hist/2",       "vsw", 4, ("fesom", "hist",   2)),
    ("vsw-fesom-hist-3",FESOM+"/hist/3",       "vsw", 4, ("fesom", "hist",   3)),
    ("vsw-fesom-ssp3-1",FESOM+"/SSP3-7.0/1",  "vsw", 8, ("fesom", "ssp3",   1)),
    ("vsw-fesom-ssp3-2",FESOM+"/SSP3-7.0/2",  "vsw", 4, ("fesom", "ssp3",   2)),
    ("vsw-fesom-ssp3-3",FESOM+"/SSP3-7.0/3",  "vsw", 4, ("fesom", "ssp3",   3)),
    # ICON historical + SSP3-7.0
    ("vsw-icon-hist-1", ICON+"/hist/1",        "vsw", 8, ("icon",  "hist",   1)),
    ("vsw-icon-hist-2", ICON+"/hist/2",        "vsw", 4, ("icon",  "hist",   2)),
    ("vsw-icon-hist-3", ICON+"/hist/3",        "vsw", 4, ("icon",  "hist",   3)),
    ("vsw-icon-ssp3-1", ICON+"/SSP3-7.0/1",   "vsw", 8, ("icon",  "ssp3",   1)),
    ("vsw-icon-ssp3-2", ICON+"/SSP3-7.0/2",   "vsw", 4, ("icon",  "ssp3",   2)),
    ("vsw-icon-ssp3-3", ICON+"/SSP3-7.0/3",   "vsw", 4, ("icon",  "ssp3",   3)),
]

# Budget tracker
_budget = {"bytes": 0}

def _get(url, timeout=120):
    r = requests.get(url, timeout=timeout)
    r.raise_for_status()
    _budget["bytes"] += len(r.content)
    return r.content

def _head_size(url):
    try:
        r = requests.head(url, timeout=15)
        cl = r.headers.get("Content-Length")
        return int(cl) if cl else None
    except Exception:
        return None

def decompress(raw):
    dctx = zstd.ZstdDecompressor()
    return dctx.decompress(raw)

def get_season(month):
    if month in (12, 1, 2): return "DJF"
    if month in (3, 4, 5):  return "MAM"
    if month in (6, 7, 8):  return "JJA"
    return "SON"

# ---------------------------------------------------------------------------
# STAC fetching
# ---------------------------------------------------------------------------

def fetch_stac_all(collection):
    url = f"https://catalogue.services.eodc.eu/collections/{collection}/items?limit=100"
    all_features = []
    while url:
        d = json.loads(requests.get(url, timeout=30).content)
        all_features.extend(d.get("features", []))
        url = next((l["href"] for l in d.get("links", []) if l["rel"] == "next"), None)
    return all_features

# ---------------------------------------------------------------------------
# Zarr metadata
# ---------------------------------------------------------------------------

def fetch_zarr_meta(root_url):
    raw = _get(root_url.rstrip("/") + "/zarr.json")
    d = json.loads(raw)
    top = d.get("consolidated_metadata", {}).get("metadata", d.get("metadata", d))
    # zarr.json itself might be flat (non-consolidated) for simple stores
    return top

def parse_arrays(meta):
    """Extract array nodes from consolidated metadata dict."""
    arrays = {}
    for k, v in meta.items():
        if isinstance(v, dict) and v.get("shape"):
            cg = v.get("chunk_grid", {})
            cs = cg.get("configuration", {}).get("chunk_shape", [])
            arrays[k] = {
                "shape": v["shape"],
                "chunk_shape": cs,
                "dtype": str(v.get("data_type", "?")),
                "attrs": v.get("attributes", {}),
            }
    return arrays

def find_array(arrays, suffix):
    """Find array by trailing name component."""
    for k, v in arrays.items():
        if k == suffix or k.endswith("/" + suffix) or k.endswith("\\" + suffix):
            return k, v
    return None, None

# ---------------------------------------------------------------------------
# Lat/lon + HEALPix verification
# ---------------------------------------------------------------------------

def download_latlon(root_url):
    """Download and decompress lat/lon coordinate arrays. Returns (lat, lon) or (None, None)."""
    for ck in ["c/0", "0"]:
        try:
            lat_raw = _get(f"{root_url.rstrip('/')}/latitude/{ck}")
            lon_raw = _get(f"{root_url.rstrip('/')}/longitude/{ck}")
            lat = np.frombuffer(decompress(lat_raw), dtype="<f8")
            lon = np.frombuffer(decompress(lon_raw), dtype="<f8")
            return lat, lon
        except Exception as e:
            last_err = str(e)
    print(f"    [WARN] lat/lon download failed: {last_err}", file=sys.stderr)
    return None, None

def verify_order(lat, lon, expected_orders=(9, 10)):
    """Verify HEALPix NESTED order. Returns (order, max_dev) or (None, None)."""
    theta = np.radians(90.0 - lat)
    phi   = np.radians(lon % 360.0)
    for order in expected_orders:
        nside = 1 << order
        ipix = hp.ang2pix(nside, theta, phi, nest=True)
        tc, pc = hp.pix2ang(nside, ipix, nest=True)
        dev = np.sqrt((lat - (90.0 - np.degrees(tc)))**2 + (lon - np.degrees(pc))**2).max()
        if dev < 1e-6:
            return order, float(dev)
    return None, float(dev)

def latlon_to_nested_ids(lat, lon, order):
    """Convert lat/lon arrays to sorted array of HEALPix NESTED pixel IDs."""
    nside = 1 << order
    theta = np.radians(90.0 - lat)
    phi   = np.radians(lon % 360.0)
    return np.sort(hp.ang2pix(nside, theta, phi, nest=True))

def area_km2(n_cells, order):
    """Approximate total area of n_cells HEALPix cells at given order."""
    nside = 1 << order
    full_sphere_km2 = 4 * math.pi * 6371.0**2
    per_cell_km2 = full_sphere_km2 / (12 * nside * nside)
    return n_cells * per_cell_km2

# ---------------------------------------------------------------------------
# Time axis
# ---------------------------------------------------------------------------

def download_time_array(root_url, time_shape, time_chunk_shape):
    """Download and decompress the full time coordinate array."""
    n_total = time_shape[0] if time_shape else 0
    n_chunk = time_chunk_shape[0] if time_chunk_shape else n_total
    n_chunks = math.ceil(n_total / n_chunk) if n_chunk else 1
    chunks = []
    for ci in range(n_chunks):
        for ck_fmt in [f"c/{ci}", f"{ci}"]:
            try:
                raw = _get(f"{root_url.rstrip('/')}/time/{ck_fmt}")
                arr = np.frombuffer(decompress(raw), dtype="<i4")
                chunks.append(arr)
                break
            except Exception:
                pass
    full = np.concatenate(chunks) if chunks else None
    return full[:n_total] if full is not None else None  # trim padding from last chunk

def decode_time_facts(time_arr, units_str):
    """
    Return dict with first_date, last_date, n_steps, all_daily (bool),
    gap_indices (list of positions where step != 1).
    units_str: "days since YYYY-MM-DDTHH:MM:SS"
    """
    if time_arr is None or len(time_arr) == 0:
        return {}
    # Parse epoch from units
    after_since = units_str.split("since", 1)[-1].strip()
    epoch_str = after_since.split("T")[0].strip()
    epoch = datetime.date.fromisoformat(epoch_str)

    first_date = epoch + datetime.timedelta(days=int(time_arr[0]))
    last_date  = epoch + datetime.timedelta(days=int(time_arr[-1]))
    diffs = np.diff(time_arr.astype(np.int64))
    gap_positions = [int(i) for i in np.where(diffs != 1)[0]]
    return {
        "epoch": epoch_str,
        "first_date": str(first_date),
        "last_date":  str(last_date),
        "n_steps": len(time_arr),
        "all_daily": len(gap_positions) == 0,
        "gap_positions": gap_positions[:10],  # first 10 gaps only
        "step_sizes_unique": sorted(set(int(d) for d in diffs[:100])),
    }

# ---------------------------------------------------------------------------
# levelist
# ---------------------------------------------------------------------------

def download_levelist(root_url):
    """Download and decompress levelist coordinate array."""
    for ck in ["c/0", "0"]:
        try:
            raw = _get(f"{root_url.rstrip('/')}/levelist/{ck}")
            arr = np.frombuffer(decompress(raw), dtype="<f8")
            return arr
        except Exception:
            pass
    return None

# ---------------------------------------------------------------------------
# Chunk size inspection (HEAD)
# ---------------------------------------------------------------------------

def chunk_key_3d(ti):
    return f"c/0/{ti}/0"   # [real, time_chunk, pts]

def chunk_key_2d(ti):
    return f"c/{ti}/0"     # [time_chunk, pts]

def head_chunk_sizes(root_url, variable, n_time_chunks, ndim):
    """HEAD first, middle, last chunk of data array. Returns dict."""
    key_fn = chunk_key_3d if ndim == 3 else chunk_key_2d
    mid = n_time_chunks // 2
    last = n_time_chunks - 1
    result = {}
    for label, ti in [("first", 0), ("middle", mid), ("last", last)]:
        url = f"{root_url.rstrip('/')}/{variable}/{key_fn(ti)}"
        result[label] = {"chunk_time_idx": ti, "url": url, "compressed_bytes": _head_size(url)}
    return result

# ---------------------------------------------------------------------------
# Seasonal value statistics
# ---------------------------------------------------------------------------

def sample_seasonal(root_url, variable, ndim, var_shape, var_chunk_shape, n_chunks, epoch_str, time_arr):
    """
    Download n_chunks evenly spaced chunks of the data variable.
    Returns dict with overall and per-season stats (min, p2, median, p98, max, nan_frac).
    """
    n_time_total = var_shape[-2] if ndim == 3 else var_shape[0]
    n_time_chunk = var_chunk_shape[-2] if ndim == 3 else var_chunk_shape[0]
    n_total_chunks = math.ceil(n_time_total / n_time_chunk)

    chunk_indices = np.round(np.linspace(0, n_total_chunks - 1, n_chunks)).astype(int)
    chunk_indices = list(dict.fromkeys(chunk_indices))  # deduplicate keeping order

    epoch = datetime.date.fromisoformat(epoch_str)
    key_fn = chunk_key_3d if ndim == 3 else chunk_key_2d

    seasons = {"DJF": [], "MAM": [], "JJA": [], "SON": []}
    all_valid = []
    total_elements = 0
    total_nan = 0
    chunk_sizes = {}

    for ci in chunk_indices:
        url = f"{root_url.rstrip('/')}/{variable}/{key_fn(ci)}"
        try:
            raw = _get(url)
        except Exception as e:
            print(f"      [WARN] chunk {ci} download failed: {e}", file=sys.stderr)
            continue
        chunk_sizes[ci] = len(raw)

        data = np.frombuffer(decompress(raw), dtype="<f8")

        # Determine time range for this chunk
        t_start_global = ci * n_time_chunk
        n_days_in_chunk = min(n_time_chunk, n_time_total - t_start_global)

        # Reshape
        if ndim == 3:
            n_real = var_shape[0]
            n_pts  = var_shape[-1]
            full_size = n_real * n_time_chunk * n_pts
            if len(data) < full_size:
                data = np.pad(data, (0, full_size - len(data)), constant_values=np.nan)
            data = data.reshape(n_real, n_time_chunk, n_pts)
        else:
            n_pts  = var_shape[-1]
            full_size = n_time_chunk * n_pts
            if len(data) < full_size:
                data = np.pad(data, (0, full_size - len(data)), constant_values=np.nan)
            data = data.reshape(n_time_chunk, n_pts)

        for day_in_chunk in range(n_days_in_chunk):
            t_global = t_start_global + day_in_chunk
            # actual time value
            day_offset = int(time_arr[t_global]) if time_arr is not None and t_global < len(time_arr) else t_global
            actual_date = epoch + datetime.timedelta(days=day_offset)
            season = get_season(actual_date.month)

            if ndim == 3:
                vals = data[:, day_in_chunk, :].ravel()
            else:
                vals = data[day_in_chunk, :].ravel()

            total_elements += len(vals)
            nan_mask = np.isnan(vals)
            total_nan += int(nan_mask.sum())
            valid = vals[~nan_mask]
            if len(valid):
                seasons[season].extend(valid.tolist())
                all_valid.extend(valid.tolist())

    def stats(vals):
        if not vals:
            return None
        v = np.array(vals)
        return {
            "n": len(v),
            "min":    round(float(v.min()), 4),
            "p2":     round(float(np.percentile(v, 2)), 4),
            "median": round(float(np.median(v)), 4),
            "p98":    round(float(np.percentile(v, 98)), 4),
            "max":    round(float(v.max()), 4),
        }

    result = {
        "chunks_downloaded": [int(c) for c in chunk_indices],
        "chunk_sizes_bytes": {int(k): int(v) for k, v in chunk_sizes.items()},
        "total_elements_sampled": total_elements,
        "nan_fraction_overall": round(total_nan / total_elements, 6) if total_elements else None,
        "overall": stats(all_valid),
        "DJF": stats(seasons["DJF"]),
        "MAM": stats(seasons["MAM"]),
        "JJA": stats(seasons["JJA"]),
        "SON": stats(seasons["SON"]),
    }
    return result

# ---------------------------------------------------------------------------
# Cell-set comparison
# ---------------------------------------------------------------------------

def compare_cell_sets(cell_id_map):
    """
    cell_id_map: {store_id: sorted np.array of nested pixel IDs}
    Returns list of comparison records.
    """
    # Define comparison groups
    # (a) Same zarr root + experiment, different levels
    level_groups = {}
    for tid, (store, exp, level) in [(t[0], t[4]) for t in TARGETS]:
        if level is not None:
            key = (store, exp)
            level_groups.setdefault(key, []).append(tid)

    # (b) Same store root, different experiments (level 1 only)
    exp_groups = {}
    for tid, (store, exp, level) in [(t[0], t[4]) for t in TARGETS]:
        if level == 1 or level is None:
            exp_groups.setdefault(store, []).append(tid)

    # (c) Different models, same resolution (level 1 only)
    res_groups = {
        "517pt_order9_sn_vsw_level1": [t[0] for t in TARGETS if t[4][0] == "sn" and t[4][2] == 1 and t[1].endswith("/1")],
        "2067pt_order10_hist_level1": [t[0] for t in TARGETS if t[4][1] == "hist" and t[4][2] == 1 and t[4][0] in ("nemo","fesom","icon")],
        "2067pt_order10_ssp3_level1": [t[0] for t in TARGETS if t[4][1] == "ssp3" and t[4][2] == 1],
    }

    comparisons = []

    def compare_pair(id_a, id_b):
        if id_a not in cell_id_map or id_b not in cell_id_map:
            return {"a": id_a, "b": id_b, "status": "missing_data"}
        a, b = cell_id_map[id_a], cell_id_map[id_b]
        if np.array_equal(a, b):
            return {"a": id_a, "b": id_b, "status": "equal", "n_a": len(a), "n_b": len(b)}
        only_a = np.setdiff1d(a, b)
        only_b = np.setdiff1d(b, a)
        return {
            "a": id_a, "b": id_b, "status": "differ",
            "n_a": len(a), "n_b": len(b),
            "n_only_a": len(only_a), "n_only_b": len(only_b),
            "first_id_only_a": int(only_a[0]) if len(only_a) else None,
            "first_id_only_b": int(only_b[0]) if len(only_b) else None,
        }

    for (store, exp), ids in level_groups.items():
        for i in range(len(ids)):
            for j in range(i+1, len(ids)):
                c = compare_pair(ids[i], ids[j])
                c["group"] = f"(a) level comparison: {store}/{exp}"
                comparisons.append(c)

    for store, ids in exp_groups.items():
        for i in range(len(ids)):
            for j in range(i+1, len(ids)):
                c = compare_pair(ids[i], ids[j])
                c["group"] = f"(b) experiment comparison: {store}"
                comparisons.append(c)

    for label, ids in res_groups.items():
        for i in range(len(ids)):
            for j in range(i+1, len(ids)):
                c = compare_pair(ids[i], ids[j])
                c["group"] = f"(c) model comparison: {label}"
                comparisons.append(c)

    return comparisons

# ---------------------------------------------------------------------------
# Main inspection loop
# ---------------------------------------------------------------------------

def inspect_target(tid, url, variable, n_seasonal_chunks):
    print(f"\n{'─'*60}", flush=True)
    print(f"  {tid}", flush=True)
    print(f"  {url}", flush=True)

    result = {"id": tid, "url": url, "variable": variable}

    # 1. zarr.json
    try:
        meta = fetch_zarr_meta(url)
    except Exception as e:
        result["error"] = f"zarr.json: {e}"
        return result, None
    arrays = parse_arrays(meta)
    result["arrays_summary"] = {
        k: {"shape": v["shape"], "chunk_shape": v["chunk_shape"], "dtype": v["dtype"],
            "attrs_keys": list(v["attrs"].keys())}
        for k, v in arrays.items()
    }

    var_key, var_meta = find_array(arrays, variable)
    _, time_meta   = find_array(arrays, "time")
    _, lat_meta    = find_array(arrays, "latitude")
    _, lon_meta    = find_array(arrays, "longitude")
    _, real_meta   = find_array(arrays, "realization")
    _, lev_meta    = find_array(arrays, "levelist")

    if var_meta is None:
        result["error"] = f"variable '{variable}' not found in zarr.json"
        return result, None

    var_shape       = var_meta["shape"]
    var_chunk_shape = var_meta["chunk_shape"]
    ndim            = len(var_shape)
    n_time_total    = var_shape[-2] if ndim == 3 else var_shape[0]
    n_time_chunk    = var_chunk_shape[-2] if ndim >= 2 and var_chunk_shape else n_time_total
    n_time_chunks   = math.ceil(n_time_total / n_time_chunk)
    n_points        = var_shape[-1]

    result["variable"] = {
        "shape": var_shape, "chunk_shape": var_chunk_shape, "dtype": var_meta["dtype"],
        "ndim": ndim, "n_time_chunks": n_time_chunks,
    }
    result["n_points"] = n_points
    result["realization_shape"] = real_meta["shape"] if real_meta else None

    # 2. lat/lon + HEALPix
    print(f"    lat/lon + order...", flush=True)
    lat, lon = download_latlon(url)
    cell_ids = None
    if lat is not None:
        order, max_dev = verify_order(lat, lon)
        # check unique cells and duplicates
        if order is not None:
            ids = latlon_to_nested_ids(lat, lon, order)
            unique_ids = np.unique(ids)
            n_dupes = len(ids) - len(unique_ids)
            cell_ids = unique_ids
            area = area_km2(len(unique_ids), order)
            # bounding box from lat/lon
            bbox = [round(float(lon.min()),4), round(float(lat.min()),4),
                    round(float(lon.max()),4), round(float(lat.max()),4)]
        else:
            n_dupes = 0
            area = None
            bbox = None
            cell_ids = None
        result["healpix"] = {
            "n_rows": int(len(lat)),
            "n_unique_cells": int(len(unique_ids)) if order else None,
            "n_duplicates": n_dupes,
            "verified_order": order,
            "max_deviation_deg": max_dev,
            "bbox_lonlatminmax": bbox,
            "area_km2": round(area, 1) if area else None,
        }
        print(f"    order={order} unique={len(unique_ids) if order else '?'} dupes={n_dupes}", flush=True)

    # 3. Time axis
    print(f"    time axis...", flush=True)
    time_units = None
    if time_meta:
        time_units = time_meta["attrs"].get("units", "")
        time_arr = download_time_array(url, time_meta["shape"], time_meta["chunk_shape"])
        if time_arr is not None and time_units:
            tf = decode_time_facts(time_arr, time_units)
            result["time"] = {**tf, "units": time_units,
                              "calendar": time_meta["attrs"].get("calendar", "?")}
            print(f"    time: {tf.get('first_date')} → {tf.get('last_date')} "
                  f"n={tf.get('n_steps')} daily={tf.get('all_daily')} "
                  f"gaps={len(tf.get('gap_positions',[]))}", flush=True)
        else:
            time_arr = None
            result["time"] = {"units": time_units, "error": "download failed"}
    else:
        time_arr = None

    # 4. levelist
    if lev_meta:
        lev_arr = download_levelist(url)
        if lev_arr is not None:
            unique_levels = sorted(set(float(v) for v in lev_arr))
            result["levelist"] = {
                "shape": lev_meta["shape"],
                "dtype": lev_meta["dtype"],
                "unique_values": unique_levels,
                "attrs": {k: v for k, v in lev_meta["attrs"].items()},
            }
            print(f"    levelist unique: {unique_levels}", flush=True)

    # 5. HEAD chunk sizes
    print(f"    HEAD chunks...", flush=True)
    epoch_for_seasonal = None
    if time_meta and time_units:
        epoch_for_seasonal = time_units.split("since", 1)[-1].strip().split("T")[0].strip()
    result["chunk_head_sizes"] = head_chunk_sizes(url, variable, n_time_chunks, ndim)

    # 6. Seasonal value stats
    print(f"    downloading {n_seasonal_chunks} data chunks...", flush=True)
    if epoch_for_seasonal and time_arr is not None:
        result["seasonal_stats"] = sample_seasonal(
            url, variable, ndim, var_shape, var_chunk_shape,
            n_seasonal_chunks, epoch_for_seasonal, time_arr
        )
        s = result["seasonal_stats"]
        ov = s.get("overall") or {}
        print(f"    overall: min={ov.get('min')} p2={ov.get('p2')} p98={ov.get('p98')} max={ov.get('max')}", flush=True)
    else:
        result["seasonal_stats"] = {"error": "no time metadata for epoch"}

    budget_mb = _budget["bytes"] / 1024 / 1024
    print(f"    budget used: {budget_mb:.1f} MB", flush=True)

    return result, cell_ids

# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main():
    print(f"DestinE Climate DT — extended store inspection v2", flush=True)
    print(f"Date: 2026-12-01  Budget limit: 120 MB", flush=True)

    # STAC tables (with pagination)
    stac = {}
    for coll in ["climatedt-vsw", "climatedt-austria"]:
        for item in fetch_stac_all(coll):
            for ak, av in item.get("assets", {}).items():
                key = f"{coll}/{item['id']}/{ak}"
                stac[key] = {
                    "collection": coll, "item": item["id"], "asset_key": ak,
                    "title": av.get("title", ""), "description": av.get("description", ""),
                    "href": av.get("href", ""),
                }
    print(f"STAC assets: {len(stac)} across both collections", flush=True)

    results = []
    cell_id_map = {}   # store_id → sorted np.array of nested pixel IDs

    for tid, url, variable, n_seasonal_chunks, cgroup in TARGETS:
        budget_mb = _budget["bytes"] / 1024 / 1024
        if budget_mb > 115:
            print(f"\n[BUDGET] {budget_mb:.1f} MB used — skipping remaining targets", file=sys.stderr)
            break
        r, cell_ids = inspect_target(tid, url, variable, n_seasonal_chunks)
        results.append(r)
        if cell_ids is not None:
            cell_id_map[tid] = cell_ids

    print(f"\n{'='*60}", flush=True)
    print(f"Total downloaded: {_budget['bytes']/1024/1024:.1f} MB", flush=True)

    # Cell-set comparisons
    print(f"\nRunning cell-set comparisons...", flush=True)
    comparisons = compare_cell_sets(cell_id_map)

    output = {
        "inspection_date": "2026-12-01",
        "total_downloaded_mb": round(_budget["bytes"] / 1024 / 1024, 2),
        "stac_assets": stac,
        "targets": results,
        "cell_set_comparisons": comparisons,
    }

    out_path = os.path.normpath(
        os.path.join(os.path.dirname(__file__), "../../docs/climatedt-store-facts-v2.json")
    )
    class _Enc(json.JSONEncoder):
        def default(self, o):
            if isinstance(o, (np.integer,)): return int(o)
            if isinstance(o, (np.floating,)): return float(o)
            if isinstance(o, np.ndarray): return o.tolist()
            return super().default(o)

    with open(out_path, "w") as f:
        json.dump(output, f, indent=2, cls=_Enc)
    print(f"Wrote {out_path}", flush=True)
    return output


if __name__ == "__main__":
    main()
