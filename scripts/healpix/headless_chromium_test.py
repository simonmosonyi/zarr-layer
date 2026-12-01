#!/usr/bin/env python3
"""
Headless Chromium verification for HealpixCellsMode — comprehensive run.

Covers §11 items 1–5:
  1. All-cell pixel test with blank basemap, opacity 1 (N=517 and N=2 067)
  2. Clim-range analysis (cells below/above clim at t=0 and t=mid)
  3. texSubImage2D source identification (dimension tracking)
  4. CPU time per frame (update+render, p50/p99)
  5. Order-10 pixel test (N=2 067, local server)

Requirements:
  - Demo at http://localhost:3001  (cd demo && npm run dev)
  - Order-10 server at http://localhost:3458  (python scripts/healpix/serve_order10.py)
  - /home/simon/miniforge3/bin/python (playwright, zarr, numpy, pillow)

Run:
  /home/simon/miniforge3/bin/python scripts/healpix/headless_chromium_test.py
"""

import io
import json
import math
import subprocess
import sys
import numpy as np
from PIL import Image
import zarr

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
DEMO_URL = "http://localhost:3001"
PROXY_BASE = (
    "http://localhost:3001/objects-eodc/"
    "68e13833a1624f43ba2cac01376a18af:destine-climate-dt"
)
GEN2_2T_SOURCE = f"{PROXY_BASE}/2t/zarr/IFS_FESOM_story_nudging.zarr/hist"
ORDER10_SOURCE = "http://localhost:3458"

CLIM_GEN2 = (250.0, 300.0)
CLIM_ORDER10 = (270.0, 285.0)
VIEWPORT = {"width": 1280, "height": 800}
CENTER_AT = (13.5, 47.5)
ZOOM_AT = 7
T_MID_GEN2 = 1749   # ~mid-year for 3499-day series
T_LARGE = 50         # for visible pixel-change verification

# Blank-basemap background colour – pure green, outside any 'reds' palette
BG_BLANK = (0, 255, 0)

COLORMAP_JS = """
const cm = require('./demo/node_modules/@carbonplan/colormaps');
console.log(JSON.stringify(cm.makeColormap('reds', { format: 'rgb' })));
"""

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def load_colormap(name: str = "reds") -> list:
    js = f"""
const cm = require('./demo/node_modules/@carbonplan/colormaps');
console.log(JSON.stringify(cm.makeColormap('{name}', {{ format: 'rgb' }})));
"""
    r = subprocess.run(
        ["node", "-e", js],
        capture_output=True, text=True, check=True,
        cwd="/home/simon/work/zarr-layer"
    )
    return json.loads(r.stdout)


def colormap_lookup(t: float, colormap: list) -> tuple:
    idx = max(0, min(len(colormap) - 1, int(round(t * (len(colormap) - 1)))))
    return tuple(colormap[idx])


def normalize(val: float, lo: float, hi: float) -> float:
    return max(0.0, min(1.0, (val - lo) / (hi - lo)))


def mercator_to_screen(lon, lat, clon, clat, zoom, W, H):
    tile = 512
    scale = tile * (2.0 ** zoom)

    def _lx(lg):
        return (lg / 360.0 + 0.5) * scale

    def _ly(la):
        r = math.radians(la)
        return (0.5 - math.log(math.tan(math.pi / 4 + r / 2)) / (2 * math.pi)) * scale

    return int(round(_lx(lon) - _lx(clon) + W / 2)), \
           int(round(_ly(lat) - _ly(clat) + H / 2))


def sample_box(img: Image.Image, x: int, y: int, r: int = 2) -> np.ndarray:
    a = np.array(img)
    h, w = a.shape[:2]
    x0, x1 = max(0, x - r), min(w, x + r + 1)
    y0, y1 = max(0, y - r), min(h, y + r + 1)
    return a[y0:y1, x0:x1].mean(axis=(0, 1))


def is_blank_bg(rgba, threshold=20):
    return np.linalg.norm(np.array(rgba[:3]) - np.array(BG_BLANK)) < threshold


def channel_max(actual, expected):
    """Max absolute difference per channel."""
    return int(np.max(np.abs(np.array(actual[:3], float) - np.array(expected[:3], float))))


# ---------------------------------------------------------------------------
# JS instrument fragment
# ---------------------------------------------------------------------------
INIT_SCRIPT = r"""
(function () {
  // Track texSubImage2D calls with dimensions
  var texCalls = [];
  window.__texCalls = texCalls;
  window.__resetTexCalls = function () { texCalls.length = 0; };

  var origTex = WebGL2RenderingContext.prototype.texSubImage2D;
  WebGL2RenderingContext.prototype.texSubImage2D = function () {
    // args: target, level, xoffset, yoffset, width, height, format, type, data
    texCalls.push({ w: arguments[4], h: arguments[5], format: arguments[6] });
    return origTex.apply(this, arguments);
  };

  // Track bufferData calls (ARRAY_BUFFER only = vertex/index uploads)
  var bufCounts = { arrayBuffer: 0, other: 0 };
  window.__bufCounts = bufCounts;
  window.__resetBufCounts = function () { bufCounts.arrayBuffer = 0; bufCounts.other = 0; };

  var origBuf = WebGL2RenderingContext.prototype.bufferData;
  WebGL2RenderingContext.prototype.bufferData = function () {
    if (arguments[0] === this.ARRAY_BUFFER) bufCounts.arrayBuffer++;
    else bufCounts.other++;
    return origBuf.apply(this, arguments);
  };

  // Frame timing – rAF interval (refresh cadence) + zarr layer CPU time
  window.__frameTimes = [];
  window.__updateTimes = [];
  window.__renderTimes = [];
  var lastTs = null;
  function tick(ts) {
    if (lastTs !== null) window.__frameTimes.push(ts - lastTs);
    lastTs = ts;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // Patch zarr layer prerender/render after layer is created.
  // ZarrLayer has prerender() (mode.update) and render() — not update().
  // The demo sets window.__zarrlayer; we patch it once it appears.
  var patchInterval = setInterval(function () {
    var layer = window.__zarrlayer;
    if (!layer || layer.__timed) return;
    layer.__timed = true;
    clearInterval(patchInterval);

    if (layer.prerender) {
      var origPrerender = layer.prerender.bind(layer);
      layer.prerender = function () {
        var t0 = performance.now();
        var r = origPrerender.apply(this, arguments);
        window.__updateTimes.push(performance.now() - t0);
        return r;
      };
    }
    if (layer.render) {
      var origRender = layer.render.bind(layer);
      layer.render = function () {
        var t0 = performance.now();
        var r = origRender.apply(this, arguments);
        window.__renderTimes.push(performance.now() - t0);
        return r;
      };
    }
  }, 1);
})();
"""


# ---------------------------------------------------------------------------
# Shared: blank basemap helper
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Minimal R32F read-back sanity test (GPU-level, not shader-level)
# ---------------------------------------------------------------------------
R32F_SANITY_JS = r"""
() => {
  const TEST_VAL = 42.5;
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2');
    if (!gl) return {ok: false, error: 'no_webgl2'};
    if (!gl.getExtension('EXT_color_buffer_float'))
      return {ok: false, error: 'no_EXT_color_buffer_float'};
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT,
                  new Float32Array([TEST_VAL]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
                            gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE)
      return {ok: false, error: 'fb_incomplete:' + status};
    const out = new Float32Array(1);
    gl.readPixels(0, 0, 1, 1, gl.RED, gl.FLOAT, out);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    return {ok: Math.abs(out[0] - TEST_VAL) < 0.001, read: out[0], expected: TEST_VAL};
  } catch (e) {
    return {ok: false, error: String(e)};
  }
}
"""


BLANK_BASEMAP_JS = r"""
() => {
  const map = window.__map;
  if (!map) return 'no map';
  const style = map.getStyle();
  const toRemove = (style.layers || []).filter(l => l.id !== 'zarr-layer');
  for (const l of toRemove) {
    try { map.removeLayer(l.id); } catch(e) {}
  }
  // Add bright green background BELOW zarr-layer so HEALPix cells render on top.
  // map.addLayer(layer, beforeId) inserts before (below) beforeId in draw order.
  try {
    map.addLayer({
      id: '__blank_bg',
      type: 'background',
      paint: { 'background-color': '#00ff00', 'background-opacity': 1 }
    }, 'zarr-layer');
  } catch(e) {
    // Fallback: add without position (above everything) — cells will be hidden
    try { map.addLayer({ id: '__blank_bg', type: 'background', paint: { 'background-color': '#00ff00', 'background-opacity': 1 } }); } catch(e2) {}
  }
  return 'ok';
}
"""


# ---------------------------------------------------------------------------
# Core pixel-test for one dataset
# ---------------------------------------------------------------------------
def run_pixel_test(page, lat, lon, vals_t0, colormap, clim, label, tolerance=2):
    """
    Run pixel test for all cells.
    Returns list of dicts: idx, val, t, expected, actual, max_ch, pass, screen.
    """
    N = len(lat)
    img_bytes = page.screenshot()
    img = Image.open(io.BytesIO(img_bytes))

    # Batch project all cell centres via MapLibre (accounts for sidebar, zoom, etc.)
    coords_js = [[float(lon[i]), float(lat[i])] for i in range(N)]
    screen_coords = page.evaluate("""(coords) => {
        const map = window.__map;
        if (!map) return coords.map(() => null);
        return coords.map(([lng, lat]) => {
            const p = map.project([lng, lat]);
            return [Math.round(p.x), Math.round(p.y)];
        });
    }""", coords_js)

    results = []
    for idx in range(N):
        sc = screen_coords[idx]
        if sc is None:
            results.append({"idx": idx, "offscreen": True, "pass": False})
            continue
        px, py = sc
        # skip if off-screen
        if px < 0 or px >= VIEWPORT["width"] or py < 0 or py >= VIEWPORT["height"]:
            results.append({"idx": idx, "offscreen": True, "pass": False})
            continue

        rgba = sample_box(img, px, py)
        t = normalize(float(vals_t0[idx]), *clim)
        exp = colormap_lookup(t, colormap)
        act = tuple(int(round(v)) for v in rgba[:3])
        mc = channel_max(act, exp)
        # a pixel is "blank background" if it matches the green BG
        blank = is_blank_bg(rgba)
        results.append({
            "idx": idx, "val": float(vals_t0[idx]), "t": t,
            "exp": exp, "act": act, "max_ch": mc,
            "blank": blank,
            "pass": mc <= tolerance and not blank,
            "screen": (px, py),
            "offscreen": False,
        })

    n_pass = sum(1 for r in results if r.get("pass"))
    n_blank = sum(1 for r in results if r.get("blank") and not r.get("offscreen"))
    n_offscreen = sum(1 for r in results if r.get("offscreen"))
    outliers = [r for r in results if not r.get("pass") and not r.get("offscreen")]

    print(f"\n  [{label}] N={N}: pass={n_pass}  blank={n_blank}  "
          f"offscreen={n_offscreen}  fail={len(outliers)-n_blank}", flush=True)

    # Print outliers with max_ch > 2 (excluding blank-bg which are reported separately)
    real_fails = [r for r in outliers if not r.get("blank")]
    if real_fails:
        print(f"  Outliers (max_ch > 2, non-blank):", flush=True)
        print(f"  {'idx':>5}  {'val':>6}  {'t':>4}  expected        actual          max_ch", flush=True)
        for r in sorted(real_fails, key=lambda x: -x["max_ch"])[:20]:
            print(f"  {r['idx']:5d}  {r['val']:6.1f}  {r['t']:.2f}  "
                  f"({r['exp'][0]:3d},{r['exp'][1]:3d},{r['exp'][2]:3d})  "
                  f"({r['act'][0]:3d},{r['act'][1]:3d},{r['act'][2]:3d})  "
                  f"{r['max_ch']:3d}", flush=True)

    if n_blank > 0:
        print(f"  Blank-bg cells (showing green background — not rendered):", flush=True)
        blank_cells = [r for r in results if r.get("blank") and not r.get("offscreen")]
        for r in blank_cells[:10]:
            print(f"  idx={r['idx']} val={r['val']:.1f}K t={r['t']:.2f} "
                  f"exp=({r['exp'][0]},{r['exp'][1]},{r['exp'][2]})", flush=True)

    return results, n_pass, n_blank, n_offscreen


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def run():
    colormap_reds = load_colormap("reds")
    print(f"Colormap 'reds': {len(colormap_reds)} entries, "
          f"[0]={colormap_reds[0]}  [127]={colormap_reds[127]}  [-1]={colormap_reds[-1]}", flush=True)
    print(f"Note: colormap[0]={colormap_reds[0]} == map bg #1b1e23 "
          f"(cells at min clim are indistinguishable from canvas background)", flush=True)

    # ----- Data download -----
    print("\nFetching gen2 2t data …", flush=True)
    z9 = zarr.open(GEN2_2T_SOURCE, mode="r")
    lat9 = z9["latitude"][:]
    lon9 = z9["longitude"][:]
    vals9_t0 = np.array(z9["2t"][0, 0, :], dtype=float)
    vals9_tmid = np.array(z9["2t"][0, T_MID_GEN2, :], dtype=float)
    vals9_t50 = np.array(z9["2t"][0, T_LARGE, :], dtype=float)

    print(f"  N=517  t=0 range [{vals9_t0.min():.1f}, {vals9_t0.max():.1f}] K "
          f"below_clim={( vals9_t0 < CLIM_GEN2[0]).sum()}  "
          f"above_clim={(vals9_t0 > CLIM_GEN2[1]).sum()}", flush=True)
    print(f"  N=517  t={T_MID_GEN2} range [{vals9_tmid.min():.1f}, {vals9_tmid.max():.1f}] K "
          f"below_clim={(vals9_tmid < CLIM_GEN2[0]).sum()}  "
          f"above_clim={(vals9_tmid > CLIM_GEN2[1]).sum()}", flush=True)

    effective_min = min(vals9_t0.min(), vals9_tmid.min())
    effective_max = max(vals9_t0.max(), vals9_tmid.max())
    print(f"  Effective value range across both steps: [{effective_min:.1f}, {effective_max:.1f}] K", flush=True)
    print(f"  Suggested clim: [{math.floor(effective_min)}, {math.ceil(effective_max)}] K "
          f"to use full colormap range", flush=True)

    print("\nFetching order-10 synthetic data …", flush=True)
    try:
        z10 = zarr.open(ORDER10_SOURCE, mode="r")
        lat10 = z10["latitude"][:]
        lon10 = z10["longitude"][:]
        vals10_t0 = np.array(z10["2t"][0, 0, :], dtype=float)
        order10_ok = True
        print(f"  N=2067  t=0 range [{vals10_t0.min():.1f}, {vals10_t0.max():.1f}] K", flush=True)
    except Exception as e:
        print(f"  WARNING: order-10 server not available ({e})", flush=True)
        order10_ok = False

    results = {}

    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=["--use-angle=swiftshader-webgl", "--disable-web-security", "--no-sandbox"]
        )
        page = browser.new_page(viewport=VIEWPORT)
        page.add_init_script(INIT_SCRIPT)

        page.goto(DEMO_URL)
        page.wait_for_load_state("networkidle", timeout=30_000)
        page.wait_for_timeout(3000)

        # ----------------------------------------------------------------
        # Task 3: texSubImage2D dimension tracking (before switching dataset)
        # ----------------------------------------------------------------
        print("\n[Task 3] Investigating texSubImage2D sources …", flush=True)
        page.evaluate("() => { window.__resetTexCalls(); window.__resetBufCounts(); }")
        # Click via JS targeting a direct text node (Playwright text= matches subtrees,
        # which can hit a parent container before the dataset item Box)
        click_result = page.evaluate(r"""() => {
            const target = 'DestinE ClimateDT Austria — 2 m temperature';
            for (const el of document.querySelectorAll('*')) {
                for (const node of el.childNodes) {
                    if (node.nodeType === 3 && node.textContent.includes(target)) {
                        el.scrollIntoView();
                        el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                        return 'clicked: ' + el.tagName;
                    }
                }
            }
            return 'not found';
        }""")
        print(f"  Dataset click result: {click_result}", flush=True)
        page.wait_for_timeout(15_000)

        tex_initial = page.evaluate("() => window.__texCalls.map(c => ({w:c.w,h:c.h,fmt:c.format}))")
        buf_initial = page.evaluate("() => ({...window.__bufCounts})")
        print(f"  texSubImage2D calls during initial render: {len(tex_initial)}", flush=True)
        for i, c in enumerate(tex_initial):
            print(f"    call {i+1}: {c['w']}×{c['h']} format={c['fmt']}", flush=True)
        print(f"  bufferData ARRAY_BUFFER: {buf_initial['arrayBuffer']}  other: {buf_initial['other']}", flush=True)

        # Advance exactly one step via native setter (avoids the double-change
        # that slider.click()+press("ArrowRight") would cause)
        page.evaluate("() => { window.__resetTexCalls(); window.__resetBufCounts(); }")
        page.evaluate("""() => {
            const el = document.querySelector('input[type=range]');
            if (!el) return;
            const cur = parseInt(el.value, 10) || 0;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, String(cur + 1));
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        page.wait_for_timeout(4_000)

        tex_step = page.evaluate("() => window.__texCalls.map(c => ({w:c.w,h:c.h,fmt:c.format}))")
        buf_step = page.evaluate("() => ({...window.__bufCounts})")
        print(f"  texSubImage2D after +1 time step: {len(tex_step)}", flush=True)
        for i, c in enumerate(tex_step):
            print(f"    call {i+1}: {c['w']}×{c['h']} format={c['fmt']}", flush=True)
        print(f"  bufferData ARRAY_BUFFER after step: {buf_step['arrayBuffer']}", flush=True)

        # Identify our upload: N=517 → tex 23×23 (texWidth=ceil(sqrt(517))=23)
        import math as _math
        tex_w9 = _math.ceil(_math.sqrt(517))   # 23
        tex_h9 = _math.ceil(517 / tex_w9)       # 23
        our_calls = [c for c in tex_step if c["w"] == tex_w9 and c["h"] == tex_h9]
        other_calls = [c for c in tex_step if not (c["w"] == tex_w9 and c["h"] == tex_h9)]
        print(f"  Our data texture (23×23): {len(our_calls)} call(s)  "
              f"MapLibre/other: {len(other_calls)} call(s)", flush=True)
        results["task3_tex_per_step"] = len(tex_step)
        results["task3_our_tex"] = len(our_calls)
        results["task3_other_tex"] = len(other_calls)
        results["task3_buf_array_per_step"] = buf_step["arrayBuffer"]

        # ----------------------------------------------------------------
        # Task 4: CPU time (update + render, p50/p99)
        # ----------------------------------------------------------------
        print("\n[Task 4] CPU time per frame …", flush=True)
        # Let a few frames accumulate
        page.wait_for_timeout(2000)
        cpu_data = page.evaluate("""() => ({
          updateTimes: window.__updateTimes.slice(-200),
          renderTimes: window.__renderTimes.slice(-200),
          frameTimes:  window.__frameTimes.slice(-200),
        })""")
        ut = np.array(cpu_data["updateTimes"] or [0])
        rt = np.array(cpu_data["renderTimes"] or [0])
        combined = ut + rt
        ft = np.array(cpu_data["frameTimes"] or [0])
        print(f"  update():  p50={np.percentile(ut,50):.3f}ms  p99={np.percentile(ut,99):.3f}ms "
              f"  n={len(ut)}", flush=True)
        print(f"  render():  p50={np.percentile(rt,50):.3f}ms  p99={np.percentile(rt,99):.3f}ms "
              f"  n={len(rt)}", flush=True)
        print(f"  update+render combined: p50={np.percentile(combined,50):.3f}ms  "
              f"p99={np.percentile(combined,99):.3f}ms", flush=True)
        print(f"  rAF interval (refresh cadence, NOT CPU time): "
              f"p50={np.percentile(ft,50):.1f}ms  p99={np.percentile(ft,99):.1f}ms", flush=True)
        results["task4_update_p50_ms"] = f"{np.percentile(ut,50):.3f}"
        results["task4_update_p99_ms"] = f"{np.percentile(ut,99):.3f}"
        results["task4_render_p50_ms"] = f"{np.percentile(rt,50):.3f}"
        results["task4_render_p99_ms"] = f"{np.percentile(rt,99):.3f}"
        results["task4_combined_p50_ms"] = f"{np.percentile(combined,50):.3f}"
        results["task4_combined_p99_ms"] = f"{np.percentile(combined,99):.3f}"
        results["task4_raf_cadence_p50_ms"] = f"{np.percentile(ft,50):.1f}"

        # ----------------------------------------------------------------
        # Task 1a: N=517 pixel test with blank basemap
        # ----------------------------------------------------------------
        print("\n[Task 1a] Pixel test N=517 with blank basemap …", flush=True)
        slider = page.locator('input[type="range"]').first

        # Navigate back to t=0 for the test
        if slider:
            page.evaluate("""() => {
                const el = document.querySelector('input[type=range]');
                if (!el) return;
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, '0');
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }""")
            page.wait_for_timeout(5_000)

        # Blank the basemap
        blank_result = page.evaluate(BLANK_BASEMAP_JS)
        page.wait_for_timeout(1500)
        print(f"  Blank basemap: {blank_result}", flush=True)

        ss_blank = page.screenshot()
        img_blank = Image.open(io.BytesIO(ss_blank))
        img_blank.save("/tmp/healpix-verify-blank-basemap-n517.png")

        # Read actual clim from layer (auto-scale may have adjusted it)
        actual_clim9 = page.evaluate(
            "() => { const l = window.__zarrlayer; return l ? [l.clim[0], l.clim[1]] : [250,300]; }"
        )
        print(f"  Actual layer clim: {actual_clim9}", flush=True)

        rows9, n_pass9, n_blank9, n_off9 = run_pixel_test(
            page, lat9, lon9, vals9_t0, colormap_reds, tuple(actual_clim9), "N=517 blank-bg"
        )
        results["task1a_pass"] = f"{n_pass9}/517"
        results["task1a_blank_bg"] = n_blank9
        results["task1a_offscreen"] = n_off9

        # Save image for reference
        img_blank.save("/tmp/healpix-verify-blank-n517-annotated.png")

        # ----------------------------------------------------------------
        # Task 1b: pixel test with t=50 (colours change)
        # ----------------------------------------------------------------
        print("\n[Task 1b] Image diff t=0→t=50 (N=517) …", flush=True)
        page.evaluate("() => { window.__resetTexCalls(); window.__resetBufCounts(); }")
        if slider:
            page.evaluate("""(val) => {
                const el = document.querySelector('input[type=range]');
                if (!el) return;
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }""", str(T_LARGE))
            page.wait_for_timeout(6_000)
        tex_t50 = page.evaluate("() => window.__texCalls.map(c => ({w:c.w,h:c.h}))")
        buf_t50 = page.evaluate("() => window.__bufCounts.arrayBuffer")
        ss_t50 = page.screenshot()
        img_t50 = Image.open(io.BytesIO(ss_t50))
        img_t50.save("/tmp/healpix-verify-blank-n517-t50.png")

        arr0 = np.array(img_blank, float)
        arr50 = np.array(img_t50, float)
        diff = np.linalg.norm(arr0[:, :, :3] - arr50[:, :, :3], axis=2)
        print(f"  image diff mean={diff.mean():.2f}  max={diff.max():.1f}", flush=True)
        print(f"  texSubImage2D: {len(tex_t50)}  bufferData ARRAY_BUFFER: {buf_t50}", flush=True)
        results["task1b_img_diff_mean"] = f"{diff.mean():.2f}"
        results["task1b_buf_array_buffer"] = buf_t50

        # ----------------------------------------------------------------
        # Task 6: Grayscale colormap pixel test (N=517, GPU accuracy)
        # ----------------------------------------------------------------
        print("\n[Task 6] Grayscale colormap pixel test (N=517) …", flush=True)

        # Minimal R32F read-back sanity (independent WebGL2 canvas)
        r32f = page.evaluate(R32F_SANITY_JS)
        r32f_ok = isinstance(r32f, dict) and r32f.get("ok", False)
        print(f"  R32F sanity: {r32f}", flush=True)

        # Navigate back to t=0
        page.evaluate("""() => {
            const el = document.querySelector('input[type=range]');
            if (!el) return;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, '0');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        page.wait_for_timeout(3000)

        # Read the layer's current clim (auto-scale may have changed it)
        clim6 = page.evaluate(
            "() => { const l = window.__zarrlayer; return l ? [l.clim[0], l.clim[1]] : [250,300]; }"
        )
        print(f"  Layer clim for grayscale test: {clim6}", flush=True)

        # Build a 256-entry grayscale colormap (every entry distinct)
        gray_cm = [[i, i, i] for i in range(256)]
        # Compute expected colormap indices for all cells at t=0
        clim6_lo, clim6_hi = float(clim6[0]), float(clim6[1])
        def gray_idx(val):
            t = max(0.0, min(1.0, (val - clim6_lo) / (clim6_hi - clim6_lo)))
            return int(round(t * 255))
        expected_idxs9 = [gray_idx(v) for v in vals9_t0]
        min_idx = min(expected_idxs9)
        max_idx = max(expected_idxs9)
        print(f"  Expected colormap index range: [{min_idx}, {max_idx}]", flush=True)
        if min_idx == 0:
            print("  WARNING: min_idx=0 == grayscale black; SwiftShader 0-reads would be indistinguishable", flush=True)

        # Inject grayscale colormap
        inject_result = page.evaluate("""(cm) => {
            const layer = window.__zarrlayer;
            if (!layer) return 'no layer';
            if (!layer.setColormap) return 'no setColormap';
            layer.setColormap(cm);
            return 'ok';
        }""", gray_cm)
        print(f"  Inject result: {inject_result}", flush=True)
        page.wait_for_timeout(2000)

        # Pixel test with grayscale colormap, tolerance=1
        rows6, n_pass6, n_blank6, n_off6 = run_pixel_test(
            page, lat9, lon9, vals9_t0, gray_cm, tuple(clim6),
            "N=517 grayscale", tolerance=1
        )

        n_rendered6 = len(rows6) - n_blank6 - n_off6
        real_fails6 = [r for r in rows6 if not r.get("pass") and not r.get("blank") and not r.get("offscreen")]
        fail_rate6 = len(real_fails6) / max(1, n_rendered6)
        print(f"  Rendered cells: {n_rendered6}  fail rate: {fail_rate6:.1%}", flush=True)
        if fail_rate6 > 0.01:
            if not r32f_ok:
                print("  ATTRIBUTED TO SWIFTSHADER: R32F sanity also failed — same root cause", flush=True)
            else:
                print("  WARNING: >1% failures but R32F sanity PASSED → rendering pipeline bug", flush=True)
                # Log top failures for diagnosis
                for r in sorted(real_fails6, key=lambda x: -x["max_ch"])[:5]:
                    print(f"    idx={r['idx']} expected_idx={gray_idx(r['val'])} "
                          f"decoded_R={r['act'][0]} max_ch={r['max_ch']}", flush=True)
        else:
            print(f"  PASS: fail rate {fail_rate6:.1%} ≤ 1%", flush=True)

        results["task6_r32f_sanity"] = r32f_ok
        results["task6_pass"] = f"{n_pass6}/{len(rows6)}"
        results["task6_blank"] = n_blank6
        results["task6_offscreen"] = n_off6
        results["task6_fail_rate"] = f"{fail_rate6:.1%}"
        results["task6_min_expected_idx"] = min_idx
        results["task6_max_expected_idx"] = max_idx

        # Restore reds colormap so Task 5 (order-10) is not affected
        page.evaluate("""(cm) => {
            const layer = window.__zarrlayer;
            if (layer && layer.setColormap) layer.setColormap(cm);
        }""", colormap_reds)
        page.wait_for_timeout(1000)

        # ----------------------------------------------------------------
        # Task 5: N=2067 order-10 pixel test
        # ----------------------------------------------------------------
        if order10_ok:
            print("\n[Task 5] Switching to order-10 synthetic dataset (N=2 067) …", flush=True)
            # Reload page so zarr layer gets recreated with new dataset
            page.goto(DEMO_URL)
            page.wait_for_load_state("networkidle", timeout=30_000)
            page.wait_for_timeout(2_000)

            page.evaluate("() => { window.__resetTexCalls(); window.__resetBufCounts(); }")
            click10_result = page.evaluate(r"""() => {
                const target = 'Synthetic order-10 HEALPix cells';
                for (const el of document.querySelectorAll('*')) {
                    for (const node of el.childNodes) {
                        if (node.nodeType === 3 && node.textContent.includes(target)) {
                            el.scrollIntoView();
                            el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                            return 'clicked: ' + el.tagName;
                        }
                    }
                }
                return 'not found';
            }""")
            print(f"  Order-10 click result: {click10_result}", flush=True)
            page.wait_for_timeout(15_000)

            tex_10_init = page.evaluate("() => window.__texCalls.map(c => ({w:c.w,h:c.h}))")
            buf_10_init = page.evaluate("() => window.__bufCounts.arrayBuffer")
            print(f"  Initial render: texSubImage2D={len(tex_10_init)}  "
                  f"bufferData_ARRAY_BUFFER={buf_10_init}", flush=True)

            # Blank basemap
            page.evaluate(BLANK_BASEMAP_JS)
            page.wait_for_timeout(1500)

            ss_10 = page.screenshot()
            img_10 = Image.open(io.BytesIO(ss_10))
            img_10.save("/tmp/healpix-verify-blank-n2067.png")

            # CPU timing for N=2067
            page.wait_for_timeout(1000)
            cpu10 = page.evaluate("""() => ({
              updateTimes: window.__updateTimes.slice(-100),
              renderTimes: window.__renderTimes.slice(-100),
            })""")
            ut10 = np.array(cpu10["updateTimes"] or [0])
            rt10 = np.array(cpu10["renderTimes"] or [0])
            comb10 = ut10 + rt10
            print(f"  CPU N=2067: update p50={np.percentile(ut10,50):.3f}ms  "
                  f"render p50={np.percentile(rt10,50):.3f}ms  "
                  f"combined p50={np.percentile(comb10,50):.3f}ms", flush=True)

            actual_clim10 = page.evaluate(
                "() => { const l = window.__zarrlayer; return l ? [l.clim[0], l.clim[1]] : [270,285]; }"
            )
            print(f"  Actual layer clim (order-10): {actual_clim10}", flush=True)

            rows10, n_pass10, n_blank10, n_off10 = run_pixel_test(
                page, lat10, lon10, vals10_t0, colormap_reds,
                tuple(actual_clim10), "N=2067 blank-bg"
            )
            results["task5_pass"] = f"{n_pass10}/2067"
            results["task5_blank_bg"] = n_blank10
            results["task5_offscreen"] = n_off10
            results["task5_update_p50_ms"] = f"{np.percentile(ut10,50):.3f}"
            results["task5_render_p50_ms"] = f"{np.percentile(rt10,50):.3f}"
            results["task5_combined_p50_ms"] = f"{np.percentile(comb10,50):.3f}"
        else:
            results["task5_pass"] = "SKIP — order-10 server not running"

        browser.close()

    # ----------------------------------------------------------------
    # Summary
    # ----------------------------------------------------------------
    print("\n" + "=" * 72)
    print("RESULTS (copy into §11 of healpix-cells-mode.md)")
    print("=" * 72)
    for k, v in results.items():
        print(f"  {k:<40} {v}")

    # Clim summary
    print("\n--- Clim range summary (N=517) ---")
    print(f"  clim=[250, 300], t=0:   "
          f"below={int((vals9_t0 < 250).sum())}  "
          f"above={int((vals9_t0 > 300).sum())}  "
          f"in-range={(( vals9_t0 >= 250) & (vals9_t0 <= 300)).sum()}")
    print(f"  clim=[250, 300], t={T_MID_GEN2}: "
          f"below={int((vals9_tmid < 250).sum())}  "
          f"above={int((vals9_tmid > 300).sum())}  "
          f"in-range={(( vals9_tmid >= 250) & (vals9_tmid <= 300)).sum()}")
    t0_min = vals9_t0.min()
    normalised_min = normalize(float(t0_min), *CLIM_GEN2)
    exp_min = colormap_lookup(normalised_min, colormap_reds)
    print(f"  Minimum value {t0_min:.1f}K → normalised {normalised_min:.3f} "
          f"→ colormap colour {exp_min}")
    print(f"  Map background #1b1e23 = (27,30,35) = colormap[0] = {colormap_reds[0]}")
    print(f"  → cells near 250K render identically to background (by design in 'reds' palette)")
    print(f"  → Suggested clim for full palette use: [{math.floor(vals9_t0.min())}, {math.ceil(vals9_t0.max())}]")

    print("\nScreenshots: /tmp/healpix-verify-blank-*.png")
    return 0


if __name__ == "__main__":
    sys.exit(run())
