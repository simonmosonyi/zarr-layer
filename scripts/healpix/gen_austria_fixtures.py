#!/usr/bin/env python3
"""
Generate austria-order9.json and austria-order10.json fixtures for
the HealpixCellsMode alignment test.

Fetches lat/lon arrays from:
  - Order 9 (N=517):  EODC proxy at http://localhost:3001 (must be running)
  - Order 10 (N=2067): /tmp/healpix-order10-sample.zarr (must exist)

Output: src/healpix/__fixtures__/austria-order9.json
        src/healpix/__fixtures__/austria-order10.json

Format: {"order": N, "lat": [...], "lon": [...]}
"""

import json
import pathlib
import sys

try:
    import zarr
    import zarr.storage
except ImportError:
    print("ERROR: zarr not installed. Run: pip install zarr")
    sys.exit(1)

OUT_DIR = pathlib.Path(__file__).parent.parent.parent / "src/healpix/__fixtures__"


def fetch_order9() -> tuple[list, list]:
    """Fetch lat/lon for the IFS-FESOM Austria gen2 store (order 9, N=517)."""
    url = (
        "http://localhost:3001/objects-eodc/"
        "68e13833a1624f43ba2cac01376a18af:destine-climate-dt/"
        "2t/zarr/IFS_FESOM_story_nudging.zarr/hist"
    )
    print(f"  Opening order-9 store: {url}")
    store = zarr.storage.FsspecStore.from_url(url)
    z = zarr.open_group(store, mode="r", zarr_format=3)
    lat = z["latitude"][:].tolist()
    lon = z["longitude"][:].tolist()
    print(f"  Order 9: N={len(lat)}, lat=[{min(lat):.2f}, {max(lat):.2f}], lon=[{min(lon):.2f}, {max(lon):.2f}]")
    return lat, lon


def fetch_order10() -> tuple[list, list]:
    """Fetch lat/lon from the local order-10 synthetic store."""
    path = pathlib.Path("/tmp/healpix-order10-sample.zarr")
    if not path.exists():
        print(f"ERROR: {path} not found. Run build_order10_sample.py first.")
        sys.exit(1)
    print(f"  Opening order-10 store: {path}")
    z = zarr.open_group(str(path), mode="r")
    lat = z["latitude"][:].tolist()
    lon = z["longitude"][:].tolist()
    print(f"  Order 10: N={len(lat)}, lat=[{min(lat):.2f}, {max(lat):.2f}], lon=[{min(lon):.2f}, {max(lon):.2f}]")
    return lat, lon


def save(name: str, order: int, lat: list, lon: list) -> None:
    out = OUT_DIR / name
    with open(out, "w") as f:
        json.dump({"order": order, "lat": lat, "lon": lon}, f, separators=(",", ":"))
    size_kb = out.stat().st_size / 1024
    print(f"  Wrote {out} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    print("Generating Austria HEALPix fixtures …")

    print("\n[Order 9]")
    lat9, lon9 = fetch_order9()
    save("austria-order9.json", 9, lat9, lon9)

    print("\n[Order 10]")
    lat10, lon10 = fetch_order10()
    save("austria-order10.json", 10, lat10, lon10)

    print("\nDone.")
