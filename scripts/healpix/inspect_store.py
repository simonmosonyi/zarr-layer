#!/usr/bin/env python3
"""
inspect_store.py — read-only zarr v3 store inspector for HEALPix detection.

Usage:
    python inspect_store.py <zarr_store_url> [--group <group_path>] [--max-chunk-mb <n>]

Virtualenv (once):
    python3 -m venv /tmp/zarr3env
    /tmp/zarr3env/bin/pip install zstandard requests

Then:
    /tmp/zarr3env/bin/python scripts/healpix/inspect_store.py <url>

Does NOT require zarr ≥ 3; parses consolidated zarr.json directly with requests
and zstandard. Downloads at most --max-chunk-mb MB of chunk data (default 10 MB)
so the total stays under 50 MB when run on several stores.
"""

import argparse
import json
import math
import struct
import sys
from io import BytesIO

import requests

try:
    import zstandard as zstd
    HAS_ZSTD = True
except ImportError:
    HAS_ZSTD = False
    print("WARNING: zstandard not installed — chunk data will not be decoded")


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _get(url: str, timeout: int = 30) -> requests.Response:
    r = requests.get(url, timeout=timeout)
    r.raise_for_status()
    return r


def _head(url: str, timeout: int = 10) -> requests.Response:
    try:
        return requests.head(url, timeout=timeout)
    except Exception:
        return None


def cors_check(url: str) -> dict:
    """Return CORS and range-request support info."""
    try:
        r = requests.get(
            url,
            headers={"Origin": "http://localhost:3000",
                     "Range": "bytes=0-0"},
            timeout=10,
        )
        return {
            "status": r.status_code,
            "cors_header": r.headers.get("Access-Control-Allow-Origin"),
            "content_range": r.headers.get("Content-Range"),
            "accept_ranges": r.headers.get("Accept-Ranges"),
        }
    except Exception as e:
        return {"error": str(e)}


# ---------------------------------------------------------------------------
# Zarr v3 JSON parsing
# ---------------------------------------------------------------------------

def fetch_consolidated(root_url: str) -> dict | None:
    """
    Fetch zarr.json at root_url (strip trailing slash first).
    Returns the consolidated_metadata.metadata dict or None.
    """
    base = root_url.rstrip("/")
    url = f"{base}/zarr.json"
    try:
        r = _get(url)
    except requests.HTTPError:
        return None
    d = r.json()
    cm = d.get("consolidated_metadata")
    if cm and "metadata" in cm:
        return d, cm["metadata"]
    return d, {}


def array_info(meta: dict) -> dict:
    """Extract the key fields from an array's metadata dict."""
    cg = meta.get("chunk_grid", {})
    return {
        "shape": meta.get("shape"),
        "dtype": meta.get("data_type"),
        "chunks": cg.get("configuration", {}).get("chunk_shape"),
        "chunk_grid": cg.get("name"),
        "codecs": [c.get("name") for c in meta.get("codecs", [])],
        "fill_value": meta.get("fill_value"),
        "dimension_names": meta.get("dimension_names"),
        "attrs": meta.get("attributes", {}),
    }


# ---------------------------------------------------------------------------
# Chunk fetching and decoding
# ---------------------------------------------------------------------------

def _chunk_url(base: str, array_path: str, chunk_key: str) -> str:
    return f"{base}/{array_path}/c/{chunk_key}"


def _chunk_size_bytes(url: str) -> int | None:
    r = _head(url)
    if r is None or r.status_code != 200:
        return None
    cl = r.headers.get("Content-Length")
    return int(cl) if cl else None


def _decode_zstd_f64(data: bytes, n: int) -> list[float]:
    if not HAS_ZSTD:
        return []
    dctx = zstd.ZstdDecompressor()
    raw = dctx.decompress(data)
    return [struct.unpack_from("<d", raw, i * 8)[0] for i in range(min(n, len(raw) // 8))]


def _decode_zstd_i64(data: bytes, n: int) -> list[int]:
    if not HAS_ZSTD:
        return []
    dctx = zstd.ZstdDecompressor()
    raw = dctx.decompress(data)
    return [struct.unpack_from("<q", raw, i * 8)[0] for i in range(min(n, len(raw) // 8))]


def _decode_zstd_i32(data: bytes, n: int) -> list[int]:
    if not HAS_ZSTD:
        return []
    dctx = zstd.ZstdDecompressor()
    raw = dctx.decompress(data)
    return [struct.unpack_from("<i", raw, i * 4)[0] for i in range(min(n, len(raw) // 4))]


def sample_1d_array(base: str, path: str, ai: dict, max_mb: float) -> dict | None:
    """Download and decode a 1-D array chunk if small enough."""
    if ai["chunks"] is None:
        return None
    n = ai["shape"][0] if ai["shape"] else 0
    # Estimate uncompressed size
    dtype_bytes = 8  # float64 or int64
    est_bytes = n * dtype_bytes
    if est_bytes > max_mb * 1e6 * 4:  # very generous limit (account for compression)
        return {"skipped": f"estimated {est_bytes/1e6:.1f} MB"}

    url = _chunk_url(base, path, "0")
    cs = _chunk_size_bytes(url)
    if cs is None:
        return None
    if cs > max_mb * 1e6:
        return {"skipped": f"chunk {cs/1e6:.1f} MB > {max_mb} MB limit"}

    data = _get(url).content
    dtype = ai.get("dtype", "")
    if "float" in str(dtype):
        vals = _decode_zstd_f64(data, n)
    elif "int32" in str(dtype):
        vals = _decode_zstd_i32(data, n)
    else:
        vals = _decode_zstd_i64(data, n)

    if not vals:
        return None

    nan_count = sum(1 for v in vals if isinstance(v, float) and math.isnan(v))
    finite = [v for v in vals if not (isinstance(v, float) and math.isnan(v))]
    result = {
        "n": len(vals),
        "min": min(finite) if finite else None,
        "max": max(finite) if finite else None,
        "nan_count": nan_count,
        "first_10": vals[:10],
        "last_5": vals[-5:],
    }
    if len(vals) > 1:
        result["sorted"] = all(vals[i] <= vals[i + 1] for i in range(len(vals) - 1))
        result["runs"] = sum(
            1 for i in range(1, len(vals)) if vals[i] != vals[i - 1] + 1
        ) + 1
    return result


def sample_nd_chunk(base: str, path: str, ai: dict, chunk_key: str, max_mb: float) -> dict | None:
    """Download and decode one chunk of an N-D array."""
    url = _chunk_url(base, path, chunk_key)
    cs = _chunk_size_bytes(url)
    if cs is None:
        return {"error": "chunk not found"}
    if cs > max_mb * 1e6:
        return {"skipped": f"chunk {cs/1e6:.1f} MB > {max_mb} MB limit"}

    data = _get(url).content
    dtype = ai.get("dtype", "")
    chunks = ai.get("chunks") or []
    n = 1
    for d in chunks:
        n *= d

    if "float" in str(dtype):
        vals = _decode_zstd_f64(data, n)
    else:
        vals = _decode_zstd_i64(data, n)

    if not vals:
        return None

    nan_count = sum(1 for v in vals if isinstance(v, float) and math.isnan(v))
    finite = [v for v in vals if not (isinstance(v, float) and math.isnan(v))]
    return {
        "n": len(vals),
        "min": round(min(finite), 4) if finite else None,
        "max": round(max(finite), 4) if finite else None,
        "nan_fraction": round(nan_count / len(vals), 4) if vals else None,
        "first_5": [round(v, 4) if not math.isnan(v) else "NaN" for v in vals[:5]],
    }


# ---------------------------------------------------------------------------
# Main inspector
# ---------------------------------------------------------------------------

def inspect_group(base: str, group_path: str, consolidated: dict, max_mb: float):
    prefix = group_path.rstrip("/") + "/" if group_path else ""
    print(f"\n{'='*70}")
    print(f"GROUP: {prefix or '(root)'}")
    print(f"{'='*70}")

    arrays_in_group = {
        k: v for k, v in consolidated.items()
        if k.startswith(prefix) and "/" not in k[len(prefix):]
        and v.get("node_type") == "array"
    }

    if not arrays_in_group:
        print("  (no arrays directly in this group, or not in consolidated metadata)")
        return

    coord_names = {"latitude", "longitude", "lat", "lon", "time", "t",
                   "pointid", "points", "levelist", "realization"}

    for arr_key in sorted(arrays_in_group):
        ai = array_info(arrays_in_group[arr_key])
        rel = arr_key[len(prefix):]
        print(f"\n  ARRAY: {rel}")
        print(f"    shape: {ai['shape']}")
        print(f"    dtype: {ai['dtype']}")
        print(f"    chunks: {ai['chunks']}")
        print(f"    codecs: {ai['codecs']}")
        print(f"    fill_value: {ai['fill_value']}")
        print(f"    dimension_names: {ai['dimension_names']}")
        if ai["attrs"]:
            print(f"    attrs: {json.dumps(ai['attrs'])}")

        # For 1-D coordinate or cell-id arrays, fetch and decode
        is_1d = ai["shape"] and len(ai["shape"]) == 1
        is_coord = rel in coord_names
        if is_1d and (is_coord or "id" in rel.lower() or "point" in rel.lower()):
            print(f"    >> sampling 1-D array (max {max_mb} MB)...")
            sample = sample_1d_array(base, arr_key, ai, max_mb)
            if sample:
                print(f"    sample: {sample}")

        # For 2-D/3-D data arrays, estimate chunk size and optionally sample
        if ai["shape"] and len(ai["shape"]) >= 2 and rel not in coord_names:
            dims = ai["dimension_names"] or []
            chunks = ai["chunks"] or []
            n_uncompressed = sum(chunks) * 8 if chunks else 0
            n_total_chunks = 1
            shape = ai["shape"] or []
            for i, (s, c) in enumerate(zip(shape, chunks)):
                n_total_chunks *= math.ceil(s / c)
            # Estimate bytes per time step
            point_dim = next(
                (c for d, c in zip(dims, chunks)
                 if d in {"pointid", "points", "ncell", "cell"}),
                None,
            )
            time_dim = next(
                (c for d, c in zip(dims, chunks)
                 if d in {"t", "time", "time_counter"}),
                None,
            )
            print(f"    total_chunks: {n_total_chunks}")
            if time_dim and point_dim:
                bytes_per_step = point_dim * 8  # float64, one point per time step
                print(f"    bytes/time-step uncompressed: {shape[-1] * 8} bytes (all points)")
                print(f"    chunk covers all {time_dim} time steps: {'yes' if time_dim == shape[0] else 'no'}")

            # Only try to download if the first chunk is small
            first_key = "/".join("0" for _ in shape)
            cs = _chunk_size_bytes(_chunk_url(base, arr_key, first_key))
            if cs is not None:
                print(f"    first_chunk_compressed: {cs/1e6:.2f} MB")
                if cs <= max_mb * 1e6:
                    sample = sample_nd_chunk(base, arr_key, ai, first_key, max_mb)
                    if sample:
                        print(f"    sample chunk: {sample}")
                else:
                    print(f"    (skipping chunk download: {cs/1e6:.1f} MB > {max_mb} MB limit)")


def inspect_root(root_url: str, groups: list[str] | None, max_mb: float):
    base = root_url.rstrip("/")
    print(f"\nSTORE: {base}")
    print(f"{'='*70}")

    # CORS and range check
    cors = cors_check(f"{base}/zarr.json")
    print(f"\nCORS check on zarr.json:")
    print(f"  HTTP status: {cors.get('status')}")
    print(f"  Access-Control-Allow-Origin: {cors.get('cors_header', 'ABSENT')}")
    print(f"  Accept-Ranges: {cors.get('accept_ranges')}")
    print(f"  Content-Range (range req): {cors.get('content_range', 'not returned')}")

    # Fetch consolidated metadata
    print(f"\nFetching zarr.json...")
    result = fetch_consolidated(base)
    if result is None:
        print("  ERROR: zarr.json not found or not parseable")
        return
    root_doc, consolidated = result

    print(f"  zarr_format: {root_doc.get('zarr_format')}")
    print(f"  node_type: {root_doc.get('node_type')}")
    print(f"  root_attrs: {json.dumps(root_doc.get('attributes', {}))}")
    has_cm = "consolidated_metadata" in root_doc
    print(f"  consolidated_metadata: {'yes' if has_cm else 'no'}")
    print(f"  total entries in consolidated: {len(consolidated)}")

    # dggs / multiscales / grid_mapping in root attrs
    root_attrs = root_doc.get("attributes", {})
    for key in ("dggs", "multiscales", "grid_mapping_name", "healpix_nside", "healpix_order"):
        if key in root_attrs:
            print(f"  ROOT ATTR {key}: {root_attrs[key]}")

    # List top-level groups
    top_groups = sorted(set(
        k.split("/")[0] for k in consolidated
    ))
    print(f"\nTop-level groups/arrays: {top_groups}")

    # Inspect requested groups (or all if none specified)
    if groups:
        targets = groups
    else:
        # Inspect root-level arrays + first group
        targets = [""] + top_groups[:1]

    for g in targets:
        # Check for HEALPix attrs in group zarr.json
        g_url = f"{base}/{g}/zarr.json" if g else None
        if g_url:
            try:
                gd = _get(g_url).json()
                g_attrs = gd.get("attributes", {})
                print(f"\n  Group '{g}' root_attrs: {json.dumps(g_attrs)}")
                for key in ("dggs", "multiscales", "grid_mapping_name",
                            "healpix_nside", "healpix_order"):
                    if key in g_attrs:
                        print(f"  GROUP ATTR {key}: {g_attrs[key]}")
            except Exception:
                pass
        inspect_group(base, g, consolidated, max_mb)


def main():
    parser = argparse.ArgumentParser(description="Read-only zarr v3 store inspector")
    parser.add_argument("url", help="Root URL of the zarr store")
    parser.add_argument("--group", "-g", action="append", dest="groups",
                        help="Group path to inspect (repeatable); default: list all")
    parser.add_argument("--max-chunk-mb", type=float, default=10.0,
                        help="Max MB to download per chunk (default: 10)")
    args = parser.parse_args()

    inspect_root(args.url, args.groups, args.max_chunk_mb)


if __name__ == "__main__":
    main()
