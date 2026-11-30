#!/usr/bin/env python3
"""
Minimal CORS-enabled HTTP server for /tmp/healpix-order10-sample.zarr.
Serves zarr v3 chunks over HTTP on port 3458 for the demo.

Run:
  /home/simon/miniforge3/bin/python scripts/healpix/serve_order10.py
"""

import http.server
import os
import pathlib

PORT = 3458
ROOT = pathlib.Path("/tmp/healpix-order10-sample.zarr")


class CorsHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def log_message(self, fmt, *args):
        pass  # silence per-request logs


if __name__ == "__main__":
    if not ROOT.exists():
        print(f"ERROR: {ROOT} does not exist.")
        print("Run first: /home/simon/miniforge3/bin/python scripts/healpix/build_order10_sample.py")
        raise SystemExit(1)

    with http.server.HTTPServer(("", PORT), CorsHandler) as httpd:
        print(f"Serving {ROOT} on http://localhost:{PORT}")
        print("Press Ctrl+C to stop.")
        httpd.serve_forever()
