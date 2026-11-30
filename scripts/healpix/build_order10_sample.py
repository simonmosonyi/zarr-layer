#!/usr/bin/env python3
"""
Build a local synthetic zarr v3 store for order-10 HealpixCellsMode testing.

Source geometry: IFS-NEMO Austria extract (order 10, N=2067 cells).
Lat/lon downloaded from the EODC proxy via the demo server.
Temperature values: synthetic (smooth wave over Austria).

Output: /tmp/healpix-order10-sample.zarr
Structure (matches gen2 2t format):
  lat    float64 [2067]            (single chunk)
  lon    float64 [2067]            (single chunk)
  2t     float64 [1, 10, 2067]     chunks [1, 1, 2067]

Run:
  /home/simon/miniforge3/bin/python scripts/healpix/build_order10_sample.py

Then serve with:
  node demo/zarr-server.js /tmp/healpix-order10-sample.zarr
"""

import sys
import shutil
import pathlib
import numpy as np
import zarr

PROXY_BASE = (
    "http://localhost:3001/objects-eodc/"
    "68e13833a1624f43ba2cac01376a18af:destine-climate-dt"
)
IFSNEMO_SOURCE = (
    f"{PROXY_BASE}/Austria/climate-dt-austria.zarr"
    "/IFS-NEMO_sfc_ScenarioMIP_SSP3-7.0"
)

OUTPUT = pathlib.Path("/tmp/healpix-order10-sample.zarr")
N_TIMES = 10

def main():
    # ------------------------------------------------------------------
    # Download lat/lon
    # ------------------------------------------------------------------
    print("Downloading IFS-NEMO lat/lon (order 10, N=2067) …", flush=True)
    z_src = zarr.open(IFSNEMO_SOURCE, mode="r")
    lat = z_src["latitude"][:]
    lon = z_src["longitude"][:]
    N = len(lat)
    print(f"  lat shape: {lat.shape}  range [{lat.min():.3f}, {lat.max():.3f}]")
    print(f"  lon shape: {lon.shape}  range [{lon.min():.3f}, {lon.max():.3f}]")

    # ------------------------------------------------------------------
    # Generate synthetic temperature (smooth spatial wave + time offset)
    # ------------------------------------------------------------------
    print("Generating synthetic 2t values …", flush=True)
    # Normalize coordinates to [0, 1]
    lat_n = (lat - lat.min()) / (lat.max() - lat.min())
    lon_n = (lon - lon.min()) / (lon.max() - lon.min())
    # Spatial base: smooth gradient across Austria (NE warmer)
    base = 270.0 + 15.0 * (0.6 * lon_n + 0.4 * lat_n)
    # Time-varying component: each day adds a sinusoidal offset
    # shape [1, N_TIMES, N]
    t_idx = np.arange(N_TIMES)
    osc = 3.0 * np.sin(2 * np.pi * t_idx / N_TIMES)  # shape [N_TIMES]
    vals = base[None, None, :] + osc[None, :, None]   # [1, N_TIMES, N]
    vals = vals.astype(np.float64)
    print(f"  2t range [{vals.min():.1f}, {vals.max():.1f}] K")

    # ------------------------------------------------------------------
    # Write zarr v3 store
    # ------------------------------------------------------------------
    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    print(f"Writing zarr v3 store to {OUTPUT} …", flush=True)

    store = zarr.storage.LocalStore(str(OUTPUT))
    root = zarr.open_group(store, mode="w", zarr_format=3)

    lat_arr = root.create_array("latitude", shape=(N,), chunks=(N,), dtype="float64")
    lat_arr[:] = lat
    lon_arr = root.create_array("longitude", shape=(N,), chunks=(N,), dtype="float64")
    lon_arr[:] = lon
    t2_arr = root.create_array(
        "2t",
        shape=(1, N_TIMES, N),
        chunks=(1, 1, N),
        dtype="float64",
        dimension_names=["realization", "time", "points"],
    )
    t2_arr[:] = vals

    # Minimal attributes
    root["2t"].attrs["units"] = "K"
    root["2t"].attrs["long_name"] = "2 m temperature (synthetic)"

    print("Done.")
    print()
    print(f"Store:   {OUTPUT}")
    print(f"Shape:   lat [{N}]  lon [{N}]  2t [1, {N_TIMES}, {N}]")
    print(f"Chunks:  lat [{N}]  2t [1, 1, {N}]")
    print()
    print("To add to the demo, serve with:")
    print("  node demo/zarr-server.js /tmp/healpix-order10-sample.zarr")
    print()
    print("Dataset config (add to demo/datasets/austria-nemo.tsx):")
    print(f"""  healpixCells: {{ order: 10 }},
  source: 'http://localhost:8080',
  variable: '2t',
  clim: [270, 285],
  colormap: 'reds',
  zarrVersion: 3,
  center: [13.5, 47.5],
  zoom: 7,
  buildLayerProps: (state) => ({{
    selector: {{
      realization: {{ selected: 0, type: 'index' }},
      time: {{ selected: state.time, type: 'index' }},
    }},
  }}),""")
    return 0


if __name__ == "__main__":
    sys.exit(main())
