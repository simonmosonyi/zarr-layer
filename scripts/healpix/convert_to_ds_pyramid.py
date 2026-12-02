"""
Convert pyramid.zarr into Development Seed HEALPix Pyramid Zarr v1.0 format.

Output: demo/public/healpix-test/ds_pyramid.zarr

DS format layout:
  Root attrs: base_nside, min_nside, bands, parent_levels
  Groups: nside_8, nside_16, ..., nside_512  (orders 3..9)
  Per group:
    attrs:          nside, nside_parent, children_per_parent, n_cells, n_parents
    cell_id         int64   (n_cells,)   chunks (4096,)
    parent_offsets  uint64  (n_parents+1,) chunks (4096,)
    bands/t0        float32 (n_cells,)  chunks (4096,)
    bands/t1        float32 (n_cells,)  chunks (4096,)
    bands/t2        float32 (n_cells,)  chunks (4096,)
"""

import os
import time
import numpy as np
import zarr
import numcodecs

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(REPO_ROOT, "demo", "public", "healpix-test")

SRC_PATH = os.path.join(OUT_DIR, "pyramid.zarr")
DST_PATH = os.path.join(OUT_DIR, "ds_pyramid.zarr")

GZ1 = numcodecs.GZip(level=1)

# DS format parameters
PARENT_LEVELS = 6                 # children_per_parent = 4**6 = 4096
CHILDREN_PER_PARENT = 4 ** PARENT_LEVELS  # 4096
MIN_NSIDE = 8    # order 3
BASE_NSIDE = 512  # order 9
BANDS = ["t0", "t1", "t2"]

ORDERS = list(range(3, 10))  # 3..9


def convert():
    t_global = time.time()
    print(f"\n=== Converting {SRC_PATH} → {DST_PATH} ===")

    src_root = zarr.open_group(SRC_PATH, mode="r")
    dst_root = zarr.open_group(DST_PATH, mode="w")

    # Root attrs
    dst_root.attrs.update({
        "base_nside": BASE_NSIDE,
        "min_nside": MIN_NSIDE,
        "bands": BANDS,
        "parent_levels": PARENT_LEVELS,
    })

    for k in ORDERS:
        nside = 2 ** k
        n_cells = 12 * nside ** 2

        # Parent nside is nside / 64 (= nside >> 6), minimum 1
        nside_parent = max(1, nside // CHILDREN_PER_PARENT * (4 ** 0))
        # Actually: parent is 6 refinement levels up → nside / 2^6 = nside / 64
        nside_parent = max(1, nside // 64)
        n_parents = 12 * max(1, nside_parent) ** 2

        group_name = f"nside_{nside}"
        print(f"  {group_name}: n_cells={n_cells:,}, nside_parent={nside_parent}, n_parents={n_parents:,}", flush=True)

        t0 = time.time()
        grp = dst_root.require_group(group_name)
        grp.attrs.update({
            "nside": nside,
            "nside_parent": nside_parent,
            "children_per_parent": CHILDREN_PER_PARENT,
            "n_cells": n_cells,
            "n_parents": n_parents,
        })

        # cell_id — dense: cell_id[i] = i
        cell_ids = np.arange(n_cells, dtype=np.int64)
        ds_cell_id = grp.create_dataset(
            "cell_id",
            shape=(n_cells,),
            chunks=(4096,),
            dtype="int64",
            compressor=GZ1,
        )
        ds_cell_id[:] = cell_ids

        # parent_offsets — dense: every parent has exactly CHILDREN_PER_PARENT children
        # parent_offsets[p] = p * 4096,  parent_offsets[n_parents] = n_cells
        parent_offsets = np.arange(n_parents + 1, dtype=np.uint64) * np.uint64(CHILDREN_PER_PARENT)
        # Clamp last entry to n_cells (should equal for dense data)
        parent_offsets[-1] = n_cells
        ds_po = grp.create_dataset(
            "parent_offsets",
            shape=(n_parents + 1,),
            chunks=(4096,),
            dtype="uint64",
            compressor=GZ1,
        )
        ds_po[:] = parent_offsets

        # bands/t0, t1, t2 — read from pyramid.zarr
        src_grp = src_root[f"order_{k}"]
        src_tas = src_grp["tas"]  # shape (3, n_cells)
        bands_grp = grp.require_group("bands")

        for ti, band_name in enumerate(BANDS):
            data = src_tas[ti, :]  # (n_cells,) float32
            ds_band = bands_grp.create_dataset(
                band_name,
                shape=(n_cells,),
                chunks=(4096,),
                dtype="float32",
                compressor=GZ1,
            )
            ds_band[:] = data

        elapsed = time.time() - t0
        print(f"    done in {elapsed:.1f}s", flush=True)

    total = time.time() - t_global
    print(f"\nConversion complete in {total:.1f}s")

    # Report sizes
    import subprocess
    result = subprocess.run(
        ["du", "-sh", DST_PATH],
        capture_output=True, text=True,
    )
    print("ds_pyramid.zarr size:", result.stdout.strip())


if __name__ == "__main__":
    if not os.path.exists(SRC_PATH):
        raise FileNotFoundError(
            f"Source pyramid.zarr not found at {SRC_PATH}. "
            "Run make_test_data.py first."
        )
    convert()
