"""
Phase 2 HEALPix test data generator.

Creates synthetic Zarr stores under demo/public/healpix-test/:
  (a) pyramid.zarr       — dense multiscale HEALPix orders 3..9
  (b) timeseries.zarr    — single order-6 level, T=240
  (c) latlon-ref.zarr    — regular 0.1° lat/lon grid for visual comparison
"""

import os
import time
import numpy as np
import zarr
import numcodecs
import healpy as hp

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(REPO_ROOT, "demo", "public", "healpix-test")
os.makedirs(OUT_DIR, exist_ok=True)

GZ1 = numcodecs.GZip(level=1)

# ---------------------------------------------------------------------------
# Field formula  tas[t, cell] = 20*cos(lat) + 5*sin(3*lon)*cos(lat)**2 + 2*t
# ---------------------------------------------------------------------------
def tas_values(nside, t_index):
    """Return float32 array of shape (n_cells,) for given nside and time index."""
    n_cells = 12 * nside ** 2
    cell_ids = np.arange(n_cells, dtype=np.int64)
    lon_deg, lat_deg = hp.pix2ang(nside, cell_ids, nest=True, lonlat=True)
    lat_rad = np.deg2rad(lat_deg)
    lon_rad = np.deg2rad(lon_deg)
    vals = (
        20.0 * np.cos(lat_rad)
        + 5.0 * np.sin(3.0 * lon_rad) * np.cos(lat_rad) ** 2
        + 2.0 * t_index
    )
    return vals.astype(np.float32)


# ---------------------------------------------------------------------------
# (a) pyramid.zarr
# ---------------------------------------------------------------------------
def make_pyramid():
    path = os.path.join(OUT_DIR, "pyramid.zarr")
    print(f"\n=== (a) Creating {path} ===")
    t0 = time.time()

    orders = list(range(3, 10))  # 3..9
    layout = []
    for k in orders:
        layout.append({"asset": f"order_{k}", "dggs": {"refinement_level": k}})

    root = zarr.open_group(path, mode="w")
    root.attrs["multiscales"] = {"layout": layout}

    for k in orders:
        nside = 2 ** k
        n_cells = 12 * nside ** 2
        chunk_cells = 4 ** min(6, k)  # max 4096
        n_time = 3

        print(f"  order_{k}: nside={nside}, n_cells={n_cells:,}, chunks=(1,{chunk_cells})", flush=True)

        grp = root.require_group(f"order_{k}")
        grp.attrs["dggs"] = {
            "name": "healpix",
            "refinement_level": k,
            "indexing_scheme": "nested",
        }

        # tas array — write one time slice at a time to control memory
        tas = grp.create_dataset(
            "tas",
            shape=(n_time, n_cells),
            chunks=(1, chunk_cells),
            dtype="float32",
            compressor=GZ1,
        )
        for t in range(n_time):
            tas[t, :] = tas_values(nside, t)

        # crs scalar string array
        crs = grp.create_dataset(
            "crs",
            shape=(),
            dtype=object,
            object_codec=numcodecs.JSON(),
            compressor=None,
        )
        crs[()] = "healpix"
        crs.attrs["grid_mapping_name"] = "healpix"
        crs.attrs["healpix_nside"] = nside
        crs.attrs["healpix_order"] = "nest"

    elapsed = time.time() - t0
    print(f"  Done in {elapsed:.1f}s")


# ---------------------------------------------------------------------------
# (b) timeseries.zarr
# ---------------------------------------------------------------------------
def make_timeseries():
    path = os.path.join(OUT_DIR, "timeseries.zarr")
    print(f"\n=== (b) Creating {path} ===")
    t0 = time.time()

    k = 6
    nside = 2 ** k
    n_cells = 12 * nside ** 2  # 786432
    n_time = 240
    chunk_cells = 4096

    print(f"  order {k}: nside={nside}, n_cells={n_cells:,}, T={n_time}", flush=True)

    root = zarr.open_group(path, mode="w")
    root.attrs["dggs"] = {
        "name": "healpix",
        "refinement_level": k,
        "indexing_scheme": "nested",
    }

    tas = root.create_dataset(
        "tas",
        shape=(n_time, n_cells),
        chunks=(1, chunk_cells),
        dtype="float32",
        compressor=GZ1,
    )

    # Pre-compute spatial field (independent of t)
    cell_ids = np.arange(n_cells, dtype=np.int64)
    lon_deg, lat_deg = hp.pix2ang(nside, cell_ids, nest=True, lonlat=True)
    lat_rad = np.deg2rad(lat_deg)
    lon_rad = np.deg2rad(lon_deg)
    spatial = (
        20.0 * np.cos(lat_rad) + 5.0 * np.sin(3.0 * lon_rad) * np.cos(lat_rad) ** 2
    ).astype(np.float32)

    for t in range(n_time):
        if t % 60 == 0:
            print(f"    t={t}/{n_time}", flush=True)
        tas[t, :] = spatial + np.float32(2.0 * t)

    elapsed = time.time() - t0
    print(f"  Done in {elapsed:.1f}s")


# ---------------------------------------------------------------------------
# (c) latlon-ref.zarr
# ---------------------------------------------------------------------------
def make_latlon_ref():
    path = os.path.join(OUT_DIR, "latlon-ref.zarr")
    print(f"\n=== (c) Creating {path} ===")
    t0 = time.time()

    lons = np.arange(0.05, 360.0, 0.1, dtype=np.float64)   # 3600
    lats = np.arange(-89.95, 90.0, 0.1, dtype=np.float64)  # 1800
    n_lon, n_lat = len(lons), len(lats)
    n_time = 3

    print(f"  shape=({n_time}, {n_lat}, {n_lon})", flush=True)

    lat_rad_2d = np.deg2rad(lats)[:, None]  # (1800, 1)
    lon_rad_2d = np.deg2rad(lons)[None, :]  # (1, 3600)
    spatial = (
        20.0 * np.cos(lat_rad_2d)
        + 5.0 * np.sin(3.0 * lon_rad_2d) * np.cos(lat_rad_2d) ** 2
    ).astype(np.float32)  # (1800, 3600)

    root = zarr.open_group(path, mode="w")
    root.attrs["multiscales"] = {"layout": [{"asset": ".", "crs": "EPSG:4326"}]}

    tas = root.create_dataset(
        "tas",
        shape=(n_time, n_lat, n_lon),
        chunks=(1, 128, 128),
        dtype="float32",
        compressor=GZ1,
        dimension_separator="/",
    )
    tas.attrs["_ARRAY_DIMENSIONS"] = ["time", "lat", "lon"]

    for t in range(n_time):
        tas[t, :, :] = spatial + np.float32(2.0 * t)

    elapsed = time.time() - t0
    print(f"  Done in {elapsed:.1f}s")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    print(f"Output directory: {OUT_DIR}")
    make_pyramid()
    make_timeseries()
    make_latlon_ref()
    print("\nAll stores created.")

    # Report sizes
    import subprocess
    result = subprocess.run(
        ["du", "-sh", "--", *[
            os.path.join(OUT_DIR, d)
            for d in ["pyramid.zarr", "timeseries.zarr", "latlon-ref.zarr"]
            if os.path.exists(os.path.join(OUT_DIR, d))
        ]],
        capture_output=True, text=True
    )
    print("\nSizes:")
    print(result.stdout)
