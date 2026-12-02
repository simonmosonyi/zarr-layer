"""
Generate a minimal nextGEMS-style HEALPix test store for detection pattern 2 tests.

The store mimics the nextGEMS/easy.gems layout:
  - A scalar 'crs' array with CF attributes:
      grid_mapping_name = "healpix"
      healpix_nside     = 4            (order = 2, ncells = 192)
      healpix_order     = "nest"
  - 'tas' variable with shape (time=2, cell=192), chunks (1, 48)
  - 'time' coordinate array
  - Zarr v2, consolidated metadata

Output: src/healpix/__fixtures__/nextgems.zarr

Usage: python scripts/healpix/make_nextgems_test_store.py
"""

import os
import shutil
import numpy as np
import zarr

OUT_DIR = os.path.join(
    os.path.dirname(__file__), "..", "..", "src", "healpix", "__fixtures__", "nextgems.zarr"
)

def main():
    if os.path.exists(OUT_DIR):
        shutil.rmtree(OUT_DIR)

    root = zarr.open(OUT_DIR, mode="w")

    # ----- CRS scalar (CF pattern) -----
    crs = root.require_dataset("crs", shape=(), dtype="int32", chunks=())
    crs.attrs["grid_mapping_name"] = "healpix"
    crs.attrs["healpix_nside"] = 4        # order=2, ncells=192
    crs.attrs["healpix_order"] = "nest"

    # ----- Data variable -----
    nside = 4
    ncells = 12 * nside * nside          # 192
    ntimes = 2
    chunk_cells = 48                     # 48 = 4^(closest power of 4 that divides 192)

    rng = np.random.default_rng(42)
    data = rng.uniform(0, 25, size=(ntimes, ncells)).astype("float32")

    tas = root.require_dataset(
        "tas",
        shape=(ntimes, ncells),
        chunks=(1, chunk_cells),
        dtype="float32",
        compressor=None,
    )
    tas[:] = data
    tas.attrs["grid_mapping"] = "crs"
    tas.attrs["_ARRAY_DIMENSIONS"] = ["time", "cell"]

    # ----- Time coordinate -----
    time = root.require_dataset("time", shape=(ntimes,), chunks=(ntimes,), dtype="float32")
    time[:] = np.array([0.0, 1.0], dtype="float32")
    time.attrs["_ARRAY_DIMENSIONS"] = ["time"]

    # ----- Root attrs -----
    root.attrs["Conventions"] = "CF-1.8"
    root.attrs["coordinates"] = "time crs"

    # Consolidate metadata for pattern-2 detection (needs contents())
    zarr.consolidate_metadata(root.store)

    print(f"Created: {OUT_DIR}")
    print(f"  crs: scalar, healpix_nside=4, healpix_order='nest'")
    print(f"  tas: shape={tas.shape}, chunks={tas.chunks}")
    print(f"  time: {list(time[:])}")


if __name__ == "__main__":
    main()
