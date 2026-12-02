#!/usr/bin/env python3
"""
Generate golden test data for HEALPix NESTED scheme using healpy.

Outputs:
  /tmp/healpix-golden-full.json   -- full 200k entries per order
  src/healpix/__fixtures__/golden.json  -- ~5k subset (sample every Nth entry)

Run with: /tmp/healpix-venv/bin/python scripts/healpix/make_golden.py
"""

import json
import math
import os
import random
import sys

import healpy as hp
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
FIXTURE_DIR = os.path.join(REPO_ROOT, "src", "healpix", "__fixtures__")
FULL_OUTPUT = "/tmp/healpix-golden-full.json"
FIXTURE_OUTPUT = os.path.join(FIXTURE_DIR, "golden.json")

ORDERS_MAIN = [0, 1, 2, 4, 7, 10, 13]
ORDERS_CORNERS = [0, 1, 2, 4]
SAMPLES_PER_ORDER = 200_000
FIXTURE_TARGET = 5000  # approximate

os.makedirs(FIXTURE_DIR, exist_ok=True)

rng = random.Random(42)

print("Generating golden data...")

ang2pix_full = []
pix2ang_full = []
corners_full = []

for order in ORDERS_MAIN:
    nside = 1 << order
    npix = hp.nside2npix(nside)
    print(f"  order={order} nside={nside} npix={npix} ...")
    sys.stdout.flush()

    # Generate random (lon, lat) pairs and compute ang2pix
    # healpy uses theta (colatitude, 0=north pole) and phi (longitude, radians)
    lons = [rng.uniform(0, 360) for _ in range(SAMPLES_PER_ORDER)]
    lats = [rng.uniform(-90, 90) for _ in range(SAMPLES_PER_ORDER)]

    for lon, lat in zip(lons, lats):
        theta = math.radians(90 - lat)  # colatitude
        phi = math.radians(lon)
        ipix = int(hp.ang2pix(nside, theta, phi, nest=True))
        ang2pix_full.append({
            "order": order,
            "lon": lon,
            "lat": lat,
            "ipix": ipix,
        })

    # Generate random pixel ids and compute pix2ang
    # (Use same set of pixels we got from above, plus some random ones)
    unique_pixels = list(set(e["ipix"] for e in ang2pix_full if e["order"] == order))
    # Also add some random pixels
    extra = [rng.randint(0, npix - 1) for _ in range(min(10000, npix))]
    all_pixels = list(set(unique_pixels + extra))

    for ipix in all_pixels:
        theta, phi = hp.pix2ang(nside, ipix, nest=True)
        lon = math.degrees(phi)  # already in [0, 2pi) from healpy
        lat = 90 - math.degrees(theta)
        pix2ang_full.append({
            "order": order,
            "ipix": ipix,
            "lon": lon,
            "lat": lat,
        })

# Generate corner data for smaller orders
print("Generating boundary (corner) data...")
for order in ORDERS_CORNERS:
    nside = 1 << order
    npix = hp.nside2npix(nside)
    # Test up to 100 cells (or all cells if fewer)
    n_cells = min(100, npix)
    pixels = list(range(n_cells))
    print(f"  order={order} nside={nside} testing {n_cells} cells...")
    sys.stdout.flush()

    for ipix in pixels:
        # boundaries returns a 3x4 array of (x,y,z) unit vectors
        # step=1 means 4 corners, nest=True for nested scheme
        xyz = hp.boundaries(nside, ipix, step=1, nest=True)
        # xyz shape is (3, 4): rows are x, y, z; columns are the 4 corners
        corner_list = []
        for i in range(4):
            x, y, z = float(xyz[0, i]), float(xyz[1, i]), float(xyz[2, i])
            # Convert unit vector to lon, lat
            lat = math.degrees(math.asin(z))
            lon = math.degrees(math.atan2(y, x))
            if lon < 0:
                lon += 360
            corner_list.append([lon, lat])

        # Decode face, ix, iy for blockCornerAngNest
        def compact(v):
            out, i = 0, 0
            while v >> (2 * i):
                out |= ((v >> (2 * i)) & 1) << i
                i += 1
            return out

        local = ipix & (nside * nside - 1)
        ix = compact(local)
        iy = compact(local >> 1)
        face = ipix >> (2 * order)

        corners_full.append({
            "order": order,
            "ipix": ipix,
            "face": face,
            "ix": ix,
            "iy": iy,
            # healpy corner order -> (u,v) mapping: [0]=(1,1), [1]=(0,1), [2]=(0,0), [3]=(1,0)
            "corners": corner_list,
        })

print(
    f"Generated: {len(ang2pix_full)} ang2pix, "
    f"{len(pix2ang_full)} pix2ang, "
    f"{len(corners_full)} corners"
)

full_data = {
    "ang2pix": ang2pix_full,
    "pix2ang": pix2ang_full,
    "corners": corners_full,
}

print(f"Writing full data to {FULL_OUTPUT} ...")
with open(FULL_OUTPUT, "w") as f:
    json.dump(full_data, f)
print(f"  Written: {os.path.getsize(FULL_OUTPUT) / 1e6:.1f} MB")

# Create ~5k subset by sampling every Nth entry
total_ang2pix = len(ang2pix_full)
total_pix2ang = len(pix2ang_full)
total_corners = len(corners_full)

# Aim for ~2000 ang2pix, ~2000 pix2ang, all corners (usually < 500)
n_ang2pix_fixture = min(2000, total_ang2pix)
n_pix2ang_fixture = min(2000, total_pix2ang)

# Sample evenly across all orders
ang2pix_step = max(1, total_ang2pix // n_ang2pix_fixture)
pix2ang_step = max(1, total_pix2ang // n_pix2ang_fixture)

ang2pix_fixture = ang2pix_full[::ang2pix_step][:n_ang2pix_fixture]
pix2ang_fixture = pix2ang_full[::pix2ang_step][:n_pix2ang_fixture]
corners_fixture = corners_full  # keep all corner data

fixture_data = {
    "ang2pix": ang2pix_fixture,
    "pix2ang": pix2ang_fixture,
    "corners": corners_fixture,
}

print(f"Writing fixture (~5k) to {FIXTURE_OUTPUT} ...")
with open(FIXTURE_OUTPUT, "w") as f:
    json.dump(fixture_data, f)

fixture_size = os.path.getsize(FIXTURE_OUTPUT)
print(f"  Fixture: {len(ang2pix_fixture)} ang2pix + {len(pix2ang_fixture)} pix2ang + {len(corners_fixture)} corners")
print(f"  Size: {fixture_size / 1024:.1f} KB")
print("Done.")
