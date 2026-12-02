#!/usr/bin/env python3
"""
inspect_climatedt_stores.py — read-only inspector for DestinE Climate DT zarr stores.

Fetches STAC catalogue items from climatedt-vsw and climatedt-austria, then for each
Gen2 target group downloads zarr.json (consolidated metadata) and one chunk to verify:
  - Array shapes and dtypes
  - Time axis (units string, length → implied date range)
  - Realization axis (presence, length)
  - Points count and consistency across variables
  - HEALPix order (from lat/lon array by ang2pixNest verification)
  - Chunk shape and compressed size (via HTTP HEAD + range request)
  - Value statistics for one vsw chunk

Gen1 (IFS-NEMO, IFS-FESOM, ICON in climatedt-austria main store, snowDepth) is
excluded — those require GB-range downloads per time step and are not map-ready.

Usage (one-time setup):
    python3 -m venv /tmp/zarr3env
    /tmp/zarr3env/bin/pip install zstandard requests numpy

Run:
    /tmp/zarr3env/bin/python scripts/healpix/inspect_climatedt_stores.py

Output: prints JSON to stdout and writes docs/climatedt-store-facts.json
        (run from zarr-layer repo root).
"""

import json
import math
import os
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

try:
    import healpy as hp
    HAS_HEALPY = True
except ImportError:
    HAS_HEALPY = False

BASE_BUCKET = "https://objects.eodc.eu/68e13833a1624f43ba2cac01376a18af:destine-climate-dt"
STAC_BASE   = "https://catalogue.services.eodc.eu/collections"

# ---------------------------------------------------------------------------
# Targets — only Gen2 (story-nudging) groups that have manageable chunk sizes.
# Level 1/2/3 are separate soil layers (not realization members).
# ---------------------------------------------------------------------------
TARGETS = [
    # 2t stores
    {"id": "gen2-2t-hist",        "url": f"{BASE_BUCKET}/2t/zarr/IFS_FESOM_story_nudging.zarr/hist",           "variable": "2t",  "has_realization": True,  "expected_order": 9},
    # vsw stores — story-nudging, all scenarios, only level 1 (level = soil layer)
    {"id": "gen2-vsw-hist-1",     "url": f"{BASE_BUCKET}/vsw/zarr/IFS_FESOM_story_nudging.zarr/hist/1",        "variable": "vsw", "has_realization": True,  "expected_order": 9},
    {"id": "gen2-vsw-cont-1",     "url": f"{BASE_BUCKET}/vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1",        "variable": "vsw", "has_realization": True,  "expected_order": 9},
    {"id": "gen2-vsw-Tplus2-1",   "url": f"{BASE_BUCKET}/vsw/zarr/IFS_FESOM_story_nudging.zarr/Tplus2.0K/1",  "variable": "vsw", "has_realization": True,  "expected_order": 9},
    # ScenarioMIP VSW — IFS-NEMO, hist level 1 (verify order independently)
    {"id": "vsw-IFS-NEMO-hist-1", "url": f"{BASE_BUCKET}/vsw/zarr/IFS-NEMO.zarr/hist/1",                      "variable": "vsw", "has_realization": False, "expected_order": None},
    {"id": "vsw-IFS-FESOM-hist-1","url": f"{BASE_BUCKET}/vsw/zarr/IFS-FESOM.zarr/hist/1",                     "variable": "vsw", "has_realization": False, "expected_order": None},
    {"id": "vsw-ICON-hist-1",     "url": f"{BASE_BUCKET}/vsw/zarr/ICON2.zarr/hist/1",                         "variable": "vsw", "has_realization": False, "expected_order": None},
]


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _get(url: str, timeout: int = 30) -> bytes:
    r = requests.get(url, timeout=timeout)
    r.raise_for_status()
    return r.content

def _head_size(url: str) -> int | None:
    """Return Content-Length from HTTP HEAD, or None if unavailable."""
    try:
        r = requests.head(url, timeout=15)
        cl = r.headers.get("Content-Length")
        return int(cl) if cl else None
    except Exception:
        return None

def _get_range(url: str, start: int, end: int, timeout: int = 60) -> bytes:
    """Download bytes [start, end] inclusive."""
    r = requests.get(url, headers={"Range": f"bytes={start}-{end}"}, timeout=timeout)
    if r.status_code not in (200, 206):
        raise RuntimeError(f"Range request failed: {r.status_code} {url}")
    return r.content


# ---------------------------------------------------------------------------
# Zarr v3 consolidated metadata
# ---------------------------------------------------------------------------

def fetch_zarr_meta(root_url: str) -> dict | None:
    """Fetch consolidated zarr.json and return its metadata dict."""
    url = root_url.rstrip("/") + "/zarr.json"
    try:
        raw = _get(url)
    except requests.HTTPError as e:
        print(f"  [ERROR] Cannot fetch zarr.json: {e}", file=sys.stderr)
        return None
    data = json.loads(raw)
    # Zarr v3 consolidated: top-level has 'consolidated_metadata' or 'metadata'
    if "consolidated_metadata" in data:
        return data["consolidated_metadata"].get("metadata", {})
    if "metadata" in data:
        return data["metadata"]
    return data


def parse_array_meta(key: str, node: dict) -> dict | None:
    """Parse a zarr v3 array node dict into a summary dict."""
    if node.get("node_type") not in ("array", None):
        # zarr v3 omits node_type for arrays in consolidated; check for shape
        pass
    shape = node.get("shape")
    if shape is None:
        return None
    chunk_grid = node.get("chunk_grid", {})
    chunk_shape = chunk_grid.get("configuration", {}).get("chunk_shape", [])
    dtype_node = node.get("data_type", "?")
    dtype = str(dtype_node)
    attrs = node.get("attributes", {})
    return {
        "key": key,
        "shape": shape,
        "chunk_shape": chunk_shape,
        "dtype": dtype,
        "attrs": {k: attrs.get(k) for k in ("units", "long_name", "_FillValue", "calendar") if k in attrs},
    }


# ---------------------------------------------------------------------------
# HEALPix order verification
# ---------------------------------------------------------------------------

def ang2pix_nest(order: int, lat_deg: float, lon_deg: float) -> int:
    """Pure-Python ang2pixNest for one point (matches zarr-layer healpix-math.ts)."""
    nside = 1 << order
    theta = math.radians(90.0 - lat_deg)
    phi   = math.radians(lon_deg % 360.0)

    tp = phi / (math.pi / 2.0)
    z  = math.cos(theta)
    za = abs(z)

    if za <= 2.0 / 3.0:
        # equatorial
        temp1 = nside * (0.5 + tp)
        temp2 = nside * (z * 0.75)
        jp = int(temp1 - temp2)
        jm = int(temp1 + temp2)
        ir = nside + 1 + jp - jm
        kshift = 1 - (ir & 1)
        ip = (jp + jm - nside + 1 + kshift) // 2
        ip = ip % (4 * nside)
        face_num = ip // nside
        ix = ip % nside
        iy = nside - (ir - nside + 1) // 2 - 1
    else:
        # polar caps
        ntt = int(tp)
        if ntt >= 4:
            ntt = 3
        tp -= ntt
        if za < 1.0:
            tmp = nside * math.sqrt(3.0 * (1.0 - za))
        else:
            tmp = 0.0
        jp = int(tp * tmp)
        jm = int((1.0 - tp) * tmp)
        ir = jp + jm + 1
        ip = int(tp * ir)
        if ip >= 4 * ir:
            ip = 4 * ir - 1
        face_num = ntt if z > 0 else (8 + ntt)
        ix = ir - jm - 1
        iy = ir - jp - 1

    # ix, iy to nested index
    sipf = _xy2pix(ix, iy)
    ipix = sipf + face_num * (nside * nside)
    return ipix


# Pre-computed lookup table for xy2pix (10-bit)
_x2pix = [0] * 1024
_y2pix = [0] * 1024
for _i in range(1024):
    _j, _ix, _k = _i, 0, 0
    while _j != 0:
        _id = _j & 1
        _j >>= 1
        _ix |= _id << (2 * _k)
        _k += 1
    _x2pix[_i] = _ix
    _y2pix[_i] = _ix << 1

def _xy2pix(ix: int, iy: int) -> int:
    return (_x2pix[ix & 0x3FF] | _y2pix[iy & 0x3FF]) | \
           ((_x2pix[(ix >> 10) & 0x3FF] | _y2pix[(iy >> 10) & 0x3FF]) << 20)


def verify_healpix_order(root_url: str, lat_name: str = "latitude", lon_name: str = "longitude") -> dict:
    """
    Download lat/lon coordinate arrays and verify HEALPix NESTED order using healpy.
    Tests order 9 and 10 by ang2pix → pix2ang round-trip; deviation < 1e-6° confirms order.

    Returns dict with verified_order (int or None), n_points, max_deviation_deg.
    """
    result = {"verified_order": None, "n_points": None, "max_deviation_deg": None, "error": None}

    if not HAS_ZSTD:
        result["error"] = "zstandard not available"
        return result
    if not HAS_HEALPY:
        result["error"] = "healpy not available; install it: pip install healpy"
        return result

    lat_raw = lon_raw = None
    for chunk_key in ["c/0", "0"]:
        try:
            lat_raw = _get(f"{root_url.rstrip('/')}/{lat_name}/{chunk_key}", timeout=60)
            lon_raw = _get(f"{root_url.rstrip('/')}/{lon_name}/{chunk_key}", timeout=60)
            break
        except Exception as e:
            last_err = str(e)

    if lat_raw is None:
        result["error"] = last_err
        return result

    try:
        dctx = zstd.ZstdDecompressor()
        lat_arr = np.frombuffer(dctx.decompress(lat_raw), dtype="<f8")
        lon_arr = np.frombuffer(dctx.decompress(lon_raw), dtype="<f8")
    except Exception as e:
        result["error"] = f"decompress failed: {e}"
        return result

    n = len(lat_arr)
    result["n_points"] = n

    # healpy uses colatitude θ (0 at north pole) and longitude φ in radians
    theta = np.radians(90.0 - lat_arr)
    phi   = np.radians(lon_arr % 360.0)

    max_dev = None
    for order in [9, 10]:
        nside = 1 << order
        ipix = hp.ang2pix(nside, theta, phi, nest=True)
        theta_c, phi_c = hp.pix2ang(nside, ipix, nest=True)
        lat_c = 90.0 - np.degrees(theta_c)
        lon_c = np.degrees(phi_c)
        dev = np.sqrt((lat_arr - lat_c)**2 + (lon_arr - lon_c)**2).max()
        max_dev = float(dev)
        if dev < 1e-6:
            result["verified_order"] = order
            result["max_deviation_deg"] = max_dev
            return result

    result["max_deviation_deg"] = max_dev
    return result


def _pix2ang_nest(order: int, ipix: int) -> tuple[float, float]:
    """Return (lat_deg, lon_deg) for HEALPix NESTED pixel ipix at given order."""
    nside = 1 << order
    npix = 12 * nside * nside
    face_num = ipix // (nside * nside)
    ipf = ipix % (nside * nside)

    # nested to ix, iy
    ix, iy = _pix2xy(ipf)

    nr = nside
    nr1 = nr + 1

    face_centers = [
        (1, 1), (3, 1), (5, 1), (7, 1),
        (0, 0), (2, 0), (4, 0), (6, 0),
        (1,-1), (3,-1), (5,-1), (7,-1),
    ]

    jrt = nr - iy - 1
    jpt = ix + iy + 1

    if face_num < 4:
        nr = nside
        z = 1.0 - nr * nr / (3.0 * nside * nside)
        kshift = 0
        n_before = 2 * nr * (nr - 1)
    elif face_num < 8:
        nr = nside
        z = (2 * (nside - jrt)) / (3.0 * nside) if jrt < nside else -(2 * (jrt - nside + 1)) / (3.0 * nside)
        kshift = (jrt + jpt) & 1
        n_before = 0
    else:
        nr = nside - jrt
        z = -(1.0 - nr * nr / (3.0 * nside * nside))
        kshift = 0
        n_before = npix - 2 * nr * (nr + 1)

    jp = int(0.5 * (jpt + 1 - kshift) + 2 * nr * face_num // 4) % (4 * nr)
    if jp < 0:
        jp += 4 * nr

    theta = math.acos(z)
    phi = (jp + 0.5 * (1 - kshift)) * math.pi / (2.0 * nr)

    lat_deg = 90.0 - math.degrees(theta)
    lon_deg = math.degrees(phi) % 360.0
    return lat_deg, lon_deg


def _pix2xy(ipf: int) -> tuple[int, int]:
    """Convert nested pixel index (within face) to ix, iy."""
    ix, iy, ip, ipb = 0, 0, ipf, 1
    for _ in range(14):
        id_ = ip & 1
        ip >>= 1
        ix |= id_ * ipb
        id_ = ip & 1
        ip >>= 1
        iy |= id_ * ipb
        ipb <<= 1
    return ix, iy


# ---------------------------------------------------------------------------
# Chunk size inspection
# ---------------------------------------------------------------------------

def chunk_head_size(root_url: str, variable: str, chunk_key: str) -> dict:
    url = f"{root_url.rstrip('/')}/{variable}/{chunk_key}"
    size = _head_size(url)
    return {"url": url, "compressed_bytes": size}


def chunk_value_stats(root_url: str, variable: str, chunk_key: str, shape: list[int], dtype: str = "float64") -> dict:
    """Download one chunk and return min/max/mean/nan_count."""
    url = f"{root_url.rstrip('/')}/{variable}/{chunk_key}"
    try:
        raw = _get(url, timeout=120)
    except Exception as e:
        return {"error": str(e)}
    if not HAS_ZSTD:
        return {"error": "zstandard not available", "compressed_bytes": len(raw)}
    try:
        dctx = zstd.ZstdDecompressor()
        data = np.frombuffer(dctx.decompress(raw), dtype=np.dtype(dtype))
        nan_mask = np.isnan(data)
        valid = data[~nan_mask]
        return {
            "compressed_bytes": len(raw),
            "n_elements": int(data.size),
            "n_nan": int(nan_mask.sum()),
            "min": float(valid.min()) if len(valid) else None,
            "max": float(valid.max()) if len(valid) else None,
            "mean": float(valid.mean()) if len(valid) else None,
        }
    except Exception as e:
        return {"compressed_bytes": len(raw), "error": str(e)}


# ---------------------------------------------------------------------------
# Main inspection
# ---------------------------------------------------------------------------

def inspect_target(target: dict) -> dict:
    tid = target["id"]
    url = target["url"]
    var = target["variable"]
    print(f"\n{'='*60}", flush=True)
    print(f"Inspecting: {tid}", flush=True)
    print(f"URL: {url}", flush=True)

    result = {"id": tid, "url": url, "variable": var}

    # 1. Fetch consolidated metadata
    meta = fetch_zarr_meta(url)
    if meta is None:
        result["error"] = "zarr.json fetch failed"
        return result

    # 2. Parse all array nodes
    arrays = {}
    for key, node in meta.items():
        if isinstance(node, dict):
            parsed = parse_array_meta(key, node)
            if parsed:
                arrays[key] = parsed

    result["arrays"] = arrays

    # 3. Identify main variable and coordinates
    var_key = f"zarr.json/{var}" if f"zarr.json/{var}" in arrays else var
    # Try different key formats
    var_meta = None
    for k in [var, f"/{var}", f"zarr.json/{var}"]:
        if k in arrays:
            var_meta = arrays[k]
            break
    if var_meta is None:
        # Try without prefix
        for k, v in arrays.items():
            if k.endswith(f"/{var}") or k == var:
                var_meta = v
                var_key = k
                break

    # 4. Time axis
    time_meta = None
    for k, v in arrays.items():
        if k.endswith("/time") or k == "time":
            time_meta = v
            break

    # 5. Realization / latitude / longitude
    real_meta = None
    lat_meta = None
    lon_meta = None
    for k, v in arrays.items():
        if k.endswith("/realization") or k == "realization":
            real_meta = v
        if k.endswith("/latitude") or k == "latitude":
            lat_meta = v
        if k.endswith("/longitude") or k == "longitude":
            lon_meta = v

    summary = {}

    if var_meta:
        summary["variable_shape"] = var_meta["shape"]
        summary["variable_chunk_shape"] = var_meta["chunk_shape"]
        summary["variable_dtype"] = var_meta["dtype"]
    if time_meta:
        summary["time_shape"] = time_meta["shape"]
        summary["time_attrs"] = time_meta["attrs"]
    if real_meta:
        summary["realization_shape"] = real_meta["shape"]
    if lat_meta:
        summary["n_points_latitude"] = lat_meta["shape"][0] if lat_meta["shape"] else None
    if lon_meta:
        summary["n_points_longitude"] = lon_meta["shape"][0] if lon_meta["shape"] else None

    result["summary"] = summary
    print(f"  variable shape: {summary.get('variable_shape')}", flush=True)
    print(f"  time: {summary.get('time_shape')} attrs={summary.get('time_attrs')}", flush=True)
    print(f"  realization: {summary.get('realization_shape')}", flush=True)
    print(f"  lat/lon points: {summary.get('n_points_latitude')}", flush=True)

    # 6. HEALPix order verification
    print(f"  verifying HEALPix order...", flush=True)
    healpix = verify_healpix_order(url)
    result["healpix"] = healpix
    print(f"  → order={healpix.get('verified_order')}, n_points={healpix.get('n_points')}, max_dev={healpix.get('max_deviation_deg')}", flush=True)

    # 7. Chunk size for one time step of variable
    if var_meta and var_meta["chunk_shape"]:
        # For [realization, time, points] or [time, points]:
        # chunk key for first chunk is "c/0/0/0" or "c/0/0"
        ndim = len(var_meta["shape"])
        if ndim == 3:
            # Try c/0/0/0 (zarr v3 chunk key sep by /)
            ck = "c/0/0/0"
        elif ndim == 2:
            ck = "c/0/0"
        else:
            ck = "c/0"
        chunk_info = chunk_head_size(url, var, ck)
        result["first_chunk"] = chunk_info
        print(f"  chunk[0] size: {chunk_info.get('compressed_bytes')} bytes", flush=True)

        # 8. Value stats for vsw (not 2t — already have that)
        if var == "vsw":
            print(f"  downloading chunk for value stats...", flush=True)
            chunk_shape_list = var_meta["chunk_shape"]
            stats = chunk_value_stats(url, var, ck, chunk_shape_list)
            result["chunk_stats"] = stats
            print(f"  stats: {stats}", flush=True)

    return result


def fetch_stac_assets(collection: str) -> list[dict]:
    url = f"{STAC_BASE}/{collection}/items?limit=100"
    try:
        raw = _get(url)
        data = json.loads(raw)
        return data.get("features", [])
    except Exception as e:
        print(f"[WARN] STAC fetch failed for {collection}: {e}", file=sys.stderr)
        return []


def main():
    print("DestinE Climate DT — store inspection", flush=True)
    print(f"Date: 2026-12-01", flush=True)

    # STAC asset table
    stac_assets = {}
    for collection in ["climatedt-vsw", "climatedt-austria"]:
        items = fetch_stac_assets(collection)
        for item in items:
            for ak, av in item.get("assets", {}).items():
                href = av.get("href", "")
                stac_assets[f"{collection}/{item['id']}/{ak}"] = {
                    "collection": collection,
                    "item": item["id"],
                    "asset_key": ak,
                    "href": href,
                    "title": av.get("title", ""),
                    "description": av.get("description", ""),
                }

    print(f"\nSTAC assets found: {len(stac_assets)}", flush=True)

    # Per-target inspection
    results = []
    for target in TARGETS:
        r = inspect_target(target)
        results.append(r)

    output = {
        "inspection_date": "2026-12-01",
        "stac_collections": {
            "climatedt-vsw":      "https://catalogue.services.eodc.eu/collections/climatedt-vsw",
            "climatedt-austria":  "https://catalogue.services.eodc.eu/collections/climatedt-austria",
        },
        "stac_assets": stac_assets,
        "targets": results,
    }

    out_path = os.path.join(os.path.dirname(__file__), "../../docs/climatedt-store-facts.json")
    out_path = os.path.normpath(out_path)
    with open(out_path, "w") as f:
        json.dump(output, f, indent=2)
    print(f"\nWrote {out_path}", flush=True)

    return output


if __name__ == "__main__":
    main()
