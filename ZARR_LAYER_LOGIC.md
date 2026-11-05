# zarr-layer Internal Architecture

> **Repo state at time of writing**
> Branch: `main` (up to date with `origin/main`)
> Last commit: `6af782ba` — "compute mean over viewport" (2026-10-29)
> Untracked: `ZARR_LAYER_HEALPIX_AUDIT.md` (not part of this review)

---

## Summary

`@carbonplan/zarr-layer` is a MapLibre / Mapbox `CustomLayerInterface` implementation that renders multidimensional Zarr arrays directly on a WebGL map. On construction the caller supplies a URL (or custom store), a variable name, a colormap, and a data range (`clim`). When `map.addLayer(layer)` is called, the library opens the Zarr store with zarrita, reads root group metadata to decide whether the dataset is tiled (slippy-map XYZ convention) or untiled (zarr-conventions/multiscales or single-image), and begins fetching the chunks that cover the current viewport. Each chunk is decoded, fill-values are converted to NaN, the data is normalised to a fixed scale range to avoid float16 precision loss on mobile GPUs, and uploaded into a WebGL2 `TEXTURE_2D`. A GLSL vertex shader positions a quad (or, for custom projections, a Delaunay-triangulated adaptive mesh) in clip space; the fragment shader samples the data texture, applies `scale_factor`/`add_offset`, maps the result through a 1-D colormap texture, and outputs a pre-multiplied RGBA colour. Globe projection (ECEF) is handled by a separate vertex shader path. Queries (point, polygon, time-series, time-mean) are served from the same Zarr data via zarrita `get()` calls, independent of the rendering path.

---

## Pipeline Diagram

```mermaid
flowchart TD
    A["new ZarrLayer(options)"] --> B["onAdd(map, gl)"]
    B --> C["ZarrStore._initialize()"]
    C --> C1["createFetchStore / customStore\nwithConsolidatedMetadata\nwithRangeCoalescing\nwithDecodedChunkCaching"]
    C1 --> C2["_loadMetadata()\nopen root group → multiscales attrs\nopen variable array → shape/chunks/dtype/fill"]
    C2 --> C3["_getPyramidMetadata()\ndetect: tiled | untiled | none"]
    C3 --> C4["_loadSpatialMetadata()\nbounds, latIsAscending, CRS inference"]
    C4 --> D["initializeMode()"]
    D --> D1{"multiscaleType?"}
    D1 -->|tiled| E["TiledMode.initialize()"]
    D1 -->|untiled / none| F["UntiledMode.initialize()"]
    E --> G["Tiles cache created"]
    F --> H["ensureAllLevelShapes\nloadLevel(desiredIndex)"]

    B --> I["ColormapState.upload(gl)\nRGB16F 1×N texture"]

    subgraph "Per-frame (prerender + render)"
        P["prerender()"] --> P1["mode.update(map,gl)"]
        P1 --> P2["getVisibleTiles / getVisibleRegions"]
        P2 --> P3["fetchTileData / fetchRegion\n(AbortController, selectorVersion guard)"]
        P3 --> P4["store.getChunk() → zarrita decode\nnormalizeDataForTexture(fill→NaN, /fixedScale)\nupload Float32 R32F texture"]
        P4 --> RR["invalidate() → triggerRepaint()"]

        R["render()"] --> R1["resolveProjectionParams\n(MapLibre shaderData / Mapbox matrix)"]
        R1 --> R2["mode.render(renderer, context)"]
        R2 --> R3["renderer.getProgram(shaderData,…)\n(shader cache keyed on variant)"]
        R3 --> R4["applyCommonUniforms\n(clim, opacity, fillValue, scaleFactor, colormap)"]
        R4 --> R5["renderTiles / renderRegion\nbind data texture → drawArrays / drawElements"]
    end
```

---

## Section 1: Lifecycle and Map Integration

### Why

MapLibre and Mapbox both expose `CustomLayerInterface`, which gives a plugin control of a WebGL2 context but delegates projection matrix setup to the host. The library wraps this interface so that the same `ZarrLayer` class works on both renderers with minimal branching.

### How

**Construction** (`src/zarr-layer.ts:281–379`): All options are stored as private fields. No async work happens. `this.colormap = new ColormapState(colormap)` builds a `Float32Array` from the user's hex/RGB array. `this.fixedDataScale = Math.max(|clim[0]|, |clim[1]|, 1)` captures a normalisation scale that is frozen once a mode is created (`dataScaleLocked = true` at line 612).

**onAdd** (`src/zarr-layer.ts:507–575`): Called synchronously by the map; the implementation immediately fires `_onAddAsync()` without `await` so control returns to the map immediately. Inside:

1. `resolveGl()` asserts WebGL2 by checking for `drawBuffers`.
2. `this.colormap.upload(gl)` uploads the colormap as a 1-D `RGB16F` texture.
3. `new ZarrRenderer(gl, fragmentShaderSource)` creates the shader cache.
4. Event listeners are registered for `projectionchange`, `style.load`, and `move` to track globe↔flat transitions (`src/zarr-layer.ts:537–549`).
5. `initialize()` → `initializeMode()` are awaited in sequence; any error is stored in `initError` and surfaced via `onLoadingStateChange`.

**prerender** (`src/zarr-layer.ts:725–734`): Called every frame before the map renders its own tiles. Calls `mode.update(map, gl)` which recomputes visible tiles/regions and kicks off fetches.

**render** (`src/zarr-layer.ts:736–834`): Called after prerender. `resolveProjectionParams()` extracts the correct projection matrix from the differing MapLibre/Mapbox APIs. The full `RenderContext` is assembled and handed to `mode.render()`.

**renderToTile** (`src/zarr-layer.ts:836–876`): Mapbox-only. Mapbox classifies a custom layer as "draped" whenever `renderToTile` exists on the object; the library exploits this by dynamically adding or deleting the method at runtime (`configureMapboxRenderPath()`, lines 212–260) to switch between draped and direct-ECEF paths without re-adding the layer.

**shouldRerenderTiles** (`src/zarr-layer.ts:879–883`): Mapbox-only polling hook. Returns `tileNeedsRender`, which is set by `invalidate()` and cleared after each render.

**onRemove** (`src/zarr-layer.ts:918–921`): Calls `_disposeResources()` which deletes all GL objects, clears the store handle, and unregisters event listeners.

**Globe vs. Mercator detection** (`src/zarr-layer.ts:266–269` and `src/map-utils.ts`): `isGlobeProjection()` reads `map.getProjection()` and checks whether `type`/`name` is `"globe"`. On projection change the mode is notified via `mode.onProjectionChange(isGlobe)` which triggers geometry rebuild.

**Mapbox globe internals** (`src/zarr-layer.ts:67–89`): Mapbox exposes `expandedFarZProjMatrix` and `worldSize` on its internal `transform` or `painter.transform` object. The layer probes these to construct the Mapbox ECEF globe path. The access is FRAGILE — it relies on Mapbox internal API that may change across versions (commented as such at line 227).

**Setter methods**: `setOpacity`, `setClim`, `setColormap` call `invalidate()` only — no re-fetch. `setSelector` normalises the selector, recomputes band names, calls `mode.setSelector()` which aborts in-flight requests and marks visible tiles stale, then calls `invalidate()`. `setVariable` is `async`; it tears down the old `ZarrStore` and `ZarrMode`, re-runs `initialize()` and `initializeMode()`, and emits loading state transitions.

---

## Section 2: Store and Metadata Resolution

### Why

Zarr stores vary widely in format (v2/v3), metadata layout (consolidated vs. per-array), CRS, and pyramid structure. The `ZarrStore` class centralises all of this so that `TiledMode` and `UntiledMode` can share a single coherent description object.

### How

**Store creation** (`src/zarr-store.ts:260–318`): Without a custom store, `createFetchStore(url, transformRequest)` creates a zarrita `FetchStore`. The store is then wrapped with four layers via `zarr.extendStore()`:

1. `withMaybeConsolidatedMetadata` — fetches `.zmetadata` (v2) or `zarr.json` (v3) once; subsequent array opens are in-memory lookups. Falls back gracefully if the wrapper errors.
2. `withRangeCoalescing` — batches concurrent HTTP range requests within a microtask so many tile fetches share fewer round-trips.
3. `withDecodedChunkCaching` — memoises `array.getChunk()` results in a count-bounded LRU (default 512 entries); concurrent callers for the same chunk share one fetch via a `pending` map with reference-counted `AbortController`.

With a custom store (e.g. `IcechunkStore`), consolidated metadata is skipped; `withRangeCoalescing` is applied only if `getRange` exists on the store (`src/zarr-store.ts:261–309`).

**Version detection** (`src/zarr-utils.ts:25–31`): `resolveOpenFunc()` returns `zarr.open.v2`, `zarr.open.v3`, or `zarr.open` based on the `zarrVersion` option. `zarr.open` tries v3 first then falls back to v2.

**Metadata loading** (`src/zarr-store.ts:483–525`): Opens root group, reads `attrs.multiscales`, then opens the variable array at `levels[0]/variable` (or just `variable` for single-level). Extracts `dimensionNames` (zarrita unifies `_ARRAY_DIMENSIONS` for v2 and `dimension_names` for v3), `shape`, `chunks` (zarrita exposes inner chunk shape even for sharded arrays), `fillValue`, `dtype`, `scale_factor`, `add_offset`.

**Pyramid detection** (`src/zarr-store.ts:852–901` and `_parseUntiledMultiscale`):

- `multiscales.layout` present → zarr-conventions/multiscales format → `multiscaleType = 'untiled'`.
- `multiscales[0].datasets` with `pixels_per_tile` → OME-NGFF tiled pyramid → `multiscaleType = 'tiled'`.
- `multiscales[0].datasets` without `pixels_per_tile` → OME-NGFF without tiling → `multiscaleType = 'untiled'`.
- Nothing → `multiscaleType = 'untiled'` (single-level treated as untiled with one implicit level).

**CRS resolution** (`src/zarr-store.ts:224–257`): `EPSG:4326` and `EPSG:3857` are accepted directly. EQUI7GRID codes `EPSG:27701–27707` trigger `resolveEqui7GridProj4()` which looks up the hardcoded AEQD proj4 string from `EQUI7GRID_PROJ4` in `src/constants.ts`. Any other CRS string without a `proj4` option emits a warning and falls back to the inferred CRS. CRS can also be read from untiled multiscales metadata (`_crsFromMetadata = true`), which is overridden by a user-supplied `crs` option (`_crsOverride = true`).

**Bounds and latIsAscending** (`src/zarr-store.ts:604–831`): If explicit `bounds` are provided they are used immediately. Otherwise the store fetches first and last two values from the spatial coordinate arrays (using `zarr.get` slices to minimise transfer), computes edge-based bounds (pixel-center coords expanded by half a pixel), normalises 0–360° longitude to ±180°, and snaps truly global datasets to exactly ±180°. `latIsAscending` is detected from whether the second Y coordinate value is greater than the first. For tiled datasets, `latIsAscending = false` is hardcoded (row 0 = north convention). CRS is inferred from bounds: if `maxAbsX > 360` the dataset is treated as `EPSG:3857`.

**fillValue normalisation** (`src/zarr-store.ts:564–576`): Handles `"NaN"` strings, numeric strings, and regular numbers. Returns `null` for unrecognised values.

**scale_factor / add_offset**: Read from array-level attributes (`arrayAttrs.scale_factor`, `arrayAttrs.add_offset`) for the first level. Per-level values for untiled pyramids are read lazily in `getUntiledLevelMetadata()` (`src/zarr-store.ts:405–444`): float-dtype arrays are assumed to already hold physical values (`scaleFactor=1, addOffset=0`); integer-dtype arrays check per-level attrs.

---

## Section 3: Selectors and Dimensions

### Why

Zarr arrays have arbitrary extra dimensions (time, level, band, etc.) beyond lat/lon. The user specifies which slice to render via a `selector` object. The selector must be translated to integer array indices, and multi-band selectors must produce named GLSL uniform variables for custom shaders.

### How

**Normalisation** (`src/zarr-utils.ts`): `normalizeSelector(selector)` converts each entry to a `SelectorSpec {selected, type}`. Short-form `{ time: 5 }` becomes `{ time: { selected: 5, type: 'value' } }`. `hashSelector()` produces a stable JSON string for equality checking.

**Value → index lookup** (`src/tiles.ts:130–172`, `Tiles.normalizeSelection()`): For `type: 'value'`, the value is looked up in the coordinate array via `coords.indexOf(selected)`. For `type: 'index'`, the value is used directly as an array index. String selectors (e.g. band names) follow the same `indexOf` path.

**Default for unset dimensions** (`src/zarr-layer.ts:700–713`): After loading coordinate arrays, any dimension not in the selector is defaulted to `{ selected: 0 }` (i.e., index 0).

**Multi-band selectors** (`src/zarr-utils.ts`, `getBands()`): If `selector[dim]` is an array (e.g., `{ band: ['red', 'green', 'blue'] }`), each value becomes a separate named band. String values are used as-is for GLSL names; numeric values are prefixed with the dimension key (e.g., `month_1`). All names are sanitised to valid GLSL identifiers by `sanitizeGlslName()`. The resulting `bandNames` array drives `customShaderConfig` creation and determines how many textures are uploaded and sampled.

**Multiple variables** (`src/zarr-layer.ts:336`): Passing `variable: ['red', 'green']` creates one array path per variable at the same zarr level. Each variable becomes its own band. INFERRED: this is the same mechanism as multi-band single-variable selectors but opens separate zarr arrays.

**Chunk index computation for tiled mode** (`src/tiles.ts:177–227`): For each dimension, the tile XYZ coordinates directly give lon-axis and lat-axis chunk indices. Other dimensions are resolved through the selector to a single chunk index `floor(selectedIndex / chunkSize)`.

---

## Section 4: Viewport-to-Chunk Logic

### Why

Only the chunks that intersect the current viewport need to be fetched. For tiled data this follows the slippy-map convention; for untiled data it follows a region (chunk) grid over the full dataset extent.

### How

**Tiled mode — level selection** (`src/map-utils.ts`, `zoomToLevel()`): `zoomToLevel(mapZoom, maxLevelIndex)` clamps the map zoom to a pyramid level index. The level path may encode its own zoom (`parseLevelZoom(path, index)` parses numeric paths like `"4"` to get the zoom from the path name, falling back to the index).

**Tiled mode — visible tiles** (`src/tiled-mode.ts:392–430`, `getVisibleTilesWithContext()`): For EPSG:3857, `getTilesAtZoom(zoom, bounds)` converts the four map-bounds corners to tile XY using Mercator projection, then enumerates the rectangle of tiles. Antimeridian wrapping is handled by checking `nwX > seX` and extending `seX` by `maxTiles` (`src/map-utils.ts:128–136`). For EPSG:4326, `getTilesAtZoomEquirect()` uses linear latitude spacing instead of Mercator. Out-of-range Y tiles are clamped; duplicate tiles (from wrapping) are deduplicated via a `seenTiles` Set.

**Tiled mode — chunk indices** (`src/tiles.ts:177–227`): For each visible tile `[z, x, y]`, the lon dimension maps directly to `x`, the lat dimension to `y`, and non-spatial dimensions are resolved through the selector. A warning is emitted if a multi-band selector spans multiple chunks.

**Untiled mode — level selection** (`src/untiled-mode.ts`, `selectLevelForZoom()`): VERIFIED: `update()` calls `selectLevelForZoom()` which finds the level whose pixel resolution most closely matches the current viewport pixel density. The zoom is compared against the ratio of the level's shape to the world pixel dimensions. The `desiredLevelIndex` is updated, and if it differs from the currently-loading level, `loadLevel()` is called.

**Untiled mode — visible regions** (`src/untiled-mode.ts:581–708`): With no proj4, `geoToArrayIndex()` maps the viewport west/east/north/south to pixel indices, then divides by chunk size to get region indices. With proj4, a two-pass approach is used: first the viewport edges and interior are forward-projected (WGS84 → source CRS) to find candidate regions by index math; then candidate region corners are inverse-projected (source CRS → WGS84) for precise overlap testing, handling non-bijective projections that can produce false positives (`src/untiled-mode.ts:592–665`).

**Cancellation and debouncing**: Each selector version gets its own `AbortController` (stored in a `Map<version, controller>`, `src/mode-utils.ts`). On `setSelector`, `cancelAllRequests()` aborts all in-flight controllers. In tiled mode, a version guard in `fetchTile` (`tiles.ts:665`) discards results that are older than the current tile's `selectorVersion`. A `ChunkLoadingDebouncer` delays the `chunksLoading=true` emission by a short tick so cache-hit refetches (which are instant) never show the loading spinner (`src/mode-utils.ts`).

**Rapid selector changes**: The README (line 133) explicitly notes that `setSelector` is synchronous and triggers a fetch on every call. Debouncing is the caller's responsibility.

---

## Section 5: Fetching, Decoding, and Caching

### Why

Chunk fetching must be de-duplicated (two tiles requesting the same chunk should not cause two network requests or two decompression passes), cancellable (selector changes make in-flight requests stale), and memory-bounded (unlimited caching would OOM on long sessions).

### How

**Fetch path (tiled)** (`src/tiles.ts:597–692`, `Tiles.fetchTile()`):

1. `store.getLevelArray(levelPath)` returns a cached zarrita `Array` handle.
2. `computeChunkIndices()` computes the N-dimensional chunk index.
3. `array.getChunk(chunkIndices, {signal})` is called on the extended store. The `withDecodedChunkCaching` extension intercepts this: on a cache miss it fires the real fetch, stores the decoded `Chunk` in the LRU, and publishes the promise to `pending` so concurrent callers share it. On abort, `refCount` is decremented; when it reaches zero the underlying `AbortController` fires.
4. `chunk.data` (a typed array) is cast/copied to `Float32Array`.
5. `extractSliceFromChunk()` reads the within-chunk offset based on the selector and writes a 2-D band-separate result.
6. `normalizeDataForTexture(data, fillValue, fixedScale)` converts fill values to `NaN` and divides by `fixedDataScale` to keep values near 0 (safe for `R32F` on mobile GPUs that clamp half-float to ±65504).
7. Interleaved multi-band data is stored in `tile.data`; the texture is uploaded immediately.

**Fetch path (untiled)** (`src/untiled-mode.ts`, `fetchRegion()`): Instead of individual chunks, untiled mode fetches a full region using `zarr.get()` with slice arguments. The slice covers only the spatial range for that region plus the scalar (or multi-value) selector indices for other dimensions. `scale_factor`/`add_offset` are applied in JS at this point (unlike tiled mode where the shader applies them), so the shader receives `scaleFactor=1, offset=0` for untiled data.

**Decoded chunk cache** (`src/decoded-chunk-cache.ts:57–173`): A zarrita store extension using `zarr.defineArrayExtension`. The cache key is `path + '\0' + coords.join(',')`. The LRU map is bounded to 512 entries (default). The `pending` map is keyed by the same string; each entry has an `AbortController` and `refCount`. Callers increment `refCount` on join and decrement on resolution or abort. When `refCount` reaches zero after an abort, the pending entry's controller is fired.

**Tiled tile cache** (`src/tiles.ts`, `Tiles`): A `Map<string, TileData>` using insertion order for O(1) LRU. Default limit is `MAX_CACHED_TILES = 64` (`src/constants.ts:2`). `getOrCreateTile()` moves an existing tile to the end of the map on access. `evictOldTiles()` deletes from the front and calls `gl.deleteTexture/deleteBuffer` for evicted entries.

**Untiled region cache** (`src/untiled-mode.ts:271`, `regionCache`): `Map<string, RegionState>` keyed by `"levelIndex:regionX,regionY"`. Limit is `MAX_CACHED_REGIONS = 128` (line 149). `evictOldRegions()` skips keys in `visibleRegionKeys`, preserving fallback regions during level transitions.

**transformRequest** (`src/zarr-store.ts:99–137`): When provided, a custom `fetch` handler is installed on `FetchStore`. Each request URL is passed through `transformRequest(url, {method})` and the returned `{url, headers, ...overrides}` is merged onto the original request. HTTP 403 responses are remapped to 404 for S3/CloudFront compatibility (line 131).

---

## Section 6: GPU Side

### Why

WebGL2 allows floating-point textures (`R32F`) and custom shaders. Data textures store raw float values; the fragment shader applies the colour mapping at render time. This means colormap and clim changes cost only one `invalidate()` with no re-fetch.

### How

**Texture formats** (`src/webgl-utils.ts:117–138`, `getTextureFormats()`): Single-band data uses `R32F` / `gl.RED`. Two-band uses `RG32F`. Three-band uses `RGB32F`. Four or more bands use `RGBA32F`. The extensions `EXT_color_buffer_float` and `OES_texture_float_linear` are requested in `ZarrRenderer` (`src/zarr-renderer.ts:59–60`) to enable float texture rendering and linear filtering. Data textures use `NEAREST` filtering (no interpolation between pixels); the colormap texture uses `LINEAR` filtering.

**Colormap texture** (`src/colormap.ts`): Uploaded as `RGB16F`, 1 × N pixels (one pixel per color stop). In the fragment shader, `texture(colormap, vec2(clamp(norm, 0.0, 1.0), 0.5))` samples the 1-D gradient.

**Tiled mode geometry** (`src/webgl-utils.ts:203–236`, `createSubdividedQuad()`): For Mercator projection, `subdivisions = 1` (a single quad). For globe projection, `TILE_SUBDIVISIONS = 32` (`src/constants.ts:3`) — a 32×32 grid of quads emitted as a triangle strip. Each quad maps the tile extent in Mercator normalised [0,1] space. `src/tiled-mode.ts:377–390`, `updateGeometryForProjection()` regenerates geometry when globe↔flat changes and marks all tile geometries dirty.

**Untiled mode geometry** (`src/untiled-mode.ts:1080–1234`, `createRegionGeometry()`): Three paths:

- **Proj4**: `createHybridMesh()` builds an adaptive + uniform Delaunay mesh in UV space, transforms vertices to WGS84 via `cached4326Transformer`, and handles antimeridian splitting. Vertex positions are encoded as absolute WGS84 normalised [-1,1] coordinates to eliminate seams between adjacent regions (lines 133–168 of `src/mesh-reprojector.ts`). The index buffer uses `drawElements`.
- **EPSG:4326**: A subdivided quad in Mercator space. The fragment shader inverts Mercator Y to latitude for the texture lookup (no pre-reprojection on the CPU).
- **EPSG:3857**: A subdivided quad with linear texture coords. Mercator data maps directly.

**Shader cache** (`src/zarr-renderer.ts:79–99`): Shaders are compiled lazily and cached in a `Map<variantKey, ShaderProgram>`. The variant key encodes the projection mode (maplibre/mapbox, mercator/wgs84/wgs84-direct), shader prelude hash, and custom shader config. Cache is cleared when band count or `customFrag` changes.

**Vertex shader composition** (`src/shaders.ts:218–317`, `createVertexShader()`): The shader is assembled from composable GLSL string constants:

- `UNIFORMS_COMMON` — `scale`, `scale_x`, `scale_y`, `shift_x`, `shift_y`, `u_worldXOffset` position the quad.
- Coordinate transform block — one of `VERTEX_TO_MERCATOR` (Mercator input), `VERTEX_TO_WGS84_TO_MERCATOR` (WGS84 → Mercator in-shader for EPSG:4326), `VERTEX_WGS84_TO_ECEF` (MapLibre ECEF), `VERTEX_WGS84_TO_ECEF_MAPBOX` (Mapbox ECEF with Y-down and explicit radius).
- Projection output block — `PROJECT_MAPLIBRE_GLOBE` (calls `projectTile(merc)` from MapLibre prelude), `PROJECT_MAPBOX_GLOBE` (blends globe/mercator clip positions), `PROJECT_MAPLIBRE_ECEF` (backface clipping + globe/flat blend), `PROJECT_MAPBOX_ECEF` (direct `matrix * u_globe_to_merc * vec4(ecef, 1.0)` with depth bias).

**Fragment shader** (`src/shaders.ts:381–430`, `maplibreFragmentShaderSource`): The standard single-band shader:

```glsl
float texVal = texture(tex, sample_coord).r;
if (isnan(texVal)) discard;
float raw = texVal * u_dataScale;          // u_dataScale = fixedDataScale
float value = raw * u_scaleFactor + u_addOffset;
if (isnan(value)) discard;
float rescaled = (value - clim.x) / (clim.y - clim.x);
vec4 c = texture(cmap, vec2(rescaled, 0.5));
color = vec4(c.rgb, opacity);
color.rgb *= color.a;                      // pre-multiply alpha
```

`u_dataScale` (= `fixedDataScale`) reverses the normalisation applied during texture upload. `u_scaleFactor` and `u_addOffset` apply CF conventions scale/offset. `clim` maps the physical value to [0,1] for colormap lookup.

**Multi-band / custom fragment shader** (`src/shaders.ts:441–558`, `createFragmentShaderSource()`): One `sampler2D` per band, each read and de-normalised. Band values are exposed as GLSL float variables using sanitised names. The user's `customFrag` is appended verbatim after discard checks. `uniforms` from the constructor are declared as `uniform float` and bound via `gl.uniform1f` each frame.

**EPSG:4326 fragment reprojection** (`src/shaders.ts:336–375`, `FRAGMENT_SHADER_REPROJECT`): When `u_reproject == 1`, the fragment converts `v_mercatorPos.y` (normalised Mercator Y in [0,1]) to latitude via the inverse Mercator formula, then maps the latitude to a texture V coordinate using `u_latBounds` and `u_latIsAscending`. This avoids per-tile CPU reprojection for EPSG:4326 tiled data.

**Globe mode — MapLibre** (`src/shaders.ts:177–192`, `PROJECT_MAPLIBRE_ECEF`): For untiled EPSG:4326/proj4 data, WGS84 vertex positions are converted to unit-sphere ECEF (`sin(lon)cos(lat), sin(lat), cos(lon)cos(lat)`) using MapLibre's Y-UP convention. `u_projection_matrix` (from MapLibre's prelude) projects ECEF to clip space. The clipping plane dot product handles backface culling. A `mix(flatPos, globePos, t)` blends the globe and Mercator positions during the projection transition. MapLibre always uses this path for untiled EPSG:4326/proj4 data — there is no `renderPoles` option needed.

**Globe mode — Mapbox** (`src/zarr-layer.ts:212–260`, `configureMapboxRenderPath()`): The `renderToTile` method is conditionally removed from the instance to switch between draped-tile and direct-ECEF paths. The direct path is only used when `renderPoles: true`, the dataset is untiled EPSG:4326 or proj4, terrain is off, and the zoom transition is fully at the globe endpoint (`transition <= 1e-3`). The shader uses `u_globe_to_merc` (Mapbox's internal ECEF-to-Mercator transform matrix) and scales the projection matrix by `worldSize` to match Mapbox's raster pass depth behavior (`src/zarr-layer.ts:787–801`).

**World offsets** (`src/map-utils.ts`, `computeWorldOffsets()`): For datasets that repeat across the antimeridian, `u_worldXOffset` shifts the geometry by ±1.0 (a full Mercator world width) to render repeated copies west and east of the primary copy. INFERRED: used to fill the visible area when the map is zoomed out below zoom 1.

---

## Section 7: Queries

### Why

Users need to extract data values at clicked points or within drawn polygons without writing their own Zarr access code. Query results must match rendered values (same scale/offset and fill filtering as the shader).

### How

**queryData dispatch** (`src/zarr-layer.ts:931–944`): Delegates to `mode.queryData()`. Both `TiledMode` and `UntiledMode` implement this.

**Tiled mode queryData** (`src/tiled-mode.ts:556–620`, `queryRegionTiled()`): The geometry (Point/Polygon/MultiPolygon) is preprocessed by `preprocessQueryGeometry()` which canonicalises coordinates and detects antimeridian crossings. For each relevant tile, the geometry is rasterised in tile pixel space to find which pixels fall inside the polygon boundary (using a scanline table). Each pixel's lat/lon is computed by inverting the tile XYZ convention. Scale/offset/fillValue transforms are applied via `transformValue()`. Results are returned as `{ [variable]: number[], dimensions, coordinates }`.

**Untiled mode queryData** (`src/untiled-mode.ts:2750–2973`): The active level's array is read with `zarr.get()` over a pixel-bounding-box slice of the query geometry. For proj4 datasets, `computePixelBoundsFromGeometry()` uses `cachedWGS84Transformer` to transform query coordinates into source CRS pixel space. The fetched 2-D sub-array is passed to `queryRegionUntiled()` which applies the same scanline rasterisation. Antimeridian-crossing polygons on non-proj4 data trigger a two-strip fetch (west strip + east strip), with results merged afterward (`src/untiled-mode.ts:2937–2972`). For proj4 datasets, a warning is emitted and a single fetch is attempted (line 2902).

**queryTimeSeries** (`src/untiled-mode.ts:2975–`): Iterates over time indices `[start, start+step, ..., end]`. For each index it calls `queryData` with a selector override `{ [timeDim]: idx }` at a Point geometry. Scale/offset and fill filtering are applied identically to queryData. Returns `{ variable, values: number[], timeIndices: number[] }`.

**computeTimeMean** (`src/untiled-mode.ts`): Fetches the entire spatial extent of the coarsest level over a time range (`zarr.get()` with full spatial slices and a time range). If `viewportBounds` is provided, the spatial dimensions are clipped to the pixel range covering that WGS84 bounding box (via `computePixelBoundsFromGeometry()`), dramatically reducing data volume for large global datasets. The mean is computed pixel-wise in JS as `sum / count` where pixels with fillValue or NaN are excluded. Returns `{ data: Float32Array, width, height, latIsAscending, pixelOffset?, levelWidth?, levelHeight? }`. The result can be passed to `setTimeMeanData()` which stores a GPU texture that replaces live region data during render.

**setTimeMeanData** (`src/zarr-layer.ts:964–967`): Passes the result to `mode.setTimeMeanData()` on `UntiledMode`, which uploads the mean data as a texture and sets a flag that redirects `render()` to draw from that texture instead of live regions.

**Coordinate return keys** (`src/query/region-query.ts:48–69`, `findSpatialDimNames()`): For EPSG:4326 and EPSG:3857 datasets, coordinate keys are always `lat`/`lon` in WGS84 degrees. For proj4 datasets, the raw store dimension names (e.g., `y`/`x` or `projection_y_coordinate`) are used and values are in source CRS units (meters for AEQD).

---

## Section 8: Error Handling and Loading State

### Why

Async initialisation and chunk fetches can fail at any time. The library surfaces errors without crashing the map, and provides granular loading state for UI spinners.

### How

**onLoadingStateChange** (`src/types.ts:57–64`): The `LoadingState` interface has `loading` (OR of metadata+chunks), `metadata`, `chunks`, and `error?`. `emitLoadingState()` calls the callback whenever any of these change.

**Metadata errors** (`src/zarr-layer.ts:558–574`): If `initialize()` or `initializeMode()` throw, `initError` is set and logged. `_disposeResources()` cleans up GL state. The layer remains in the map but renders nothing. The user is advised to call `map.removeLayer(id)` to clean up. The error is surfaced via `onLoadingStateChange({ error })`.

**Chunk errors** (`src/tiles.ts:681–691`): `AbortError` from cancelled requests is silently swallowed. Other errors are rethrown; `TiledMode.prefetchTileData()` logs them and removes the pending keys from `pendingChunks`.

**Missing chunks**: HTTP 404 (or 403 remapped to 404 by `createFetchStore`) causes `store.getChunk()` to throw. These are treated as real errors. There is no silent "missing chunk" fallback — the error propagates to `prefetchTileData`.

**setVariable errors** (`src/zarr-layer.ts:461–475`): If re-initialisation after `setVariable` fails, the mode and store are cleaned up and `initError` is set, but the layer is not removed from the map.

**Unsupported CRS** (`src/untiled-mode.ts:356–360`): A `console.warn` is emitted if the CRS is neither EPSG:4326 nor EPSG:3857 and no `proj4` string is present. Rendering proceeds but results will be incorrect.

**Unsupported fillValue** (`src/zarr-store.ts:564–576`): Non-numeric fillValue strings that are not `"NaN"` are returned as `null`, meaning no fill masking is applied.

**ChunkLoadingDebouncer** (`src/mode-utils.ts`): The `chunksLoading=true` state is shown only after a short debounce delay. This prevents the spinner from flashing when cache hits make fetches resolve in the same microtask.

---

## Glossary

| Name                      | File                         | Role                                                                                                                                                                        |
| ------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ZarrLayer`               | `src/zarr-layer.ts`          | The public-facing `CustomLayerInterface` class. Owns the lifecycle, delegates rendering to `ZarrMode` and data access to `ZarrStore`.                                       |
| `ZarrMode`                | `src/zarr-mode.ts`           | Interface implemented by `TiledMode` and `UntiledMode`. Defines `update()`, `render()`, `setSelector()`, `queryData()`, etc.                                                |
| `TiledMode`               | `src/tiled-mode.ts`          | Handles slippy-map tile conventions (EPSG:4326 or EPSG:3857 XYZ tiles).                                                                                                     |
| `UntiledMode`             | `src/untiled-mode.ts`        | Handles zarr-conventions multiscales and single-level datasets. Supports arbitrary CRS via proj4 reprojection.                                                              |
| `ZarrStore`               | `src/zarr-store.ts`          | Wraps zarrita store with metadata parsing, bounds/CRS detection, coordinate loading, and level enumeration.                                                                 |
| `ZarrRenderer`            | `src/zarr-renderer.ts`       | Thin wrapper over the WebGL context. Manages shader program cache, applies common uniforms, delegates tile drawing to `renderTiles()`.                                      |
| `Tiles`                   | `src/tiles.ts`               | LRU tile cache for `TiledMode`. Stores `TileData` entries including raw data, band data, and WebGL resources (textures, buffers).                                           |
| `TileData`                | `src/tiles.ts`               | Per-tile state: raw `Float32Array`, band data map, GL texture/buffers, selector hash, loading flag.                                                                         |
| `RegionState`             | `src/untiled-mode.ts`        | Per-chunk/region state for `UntiledMode`, analogous to `TileData`. Includes `levelIndex`, `regionX`, `regionY`, vertex/index arrays, and band textures.                     |
| `LevelRuntime`            | `src/untiled-mode.ts`        | Atomically-committed per-level state (zarr array handle, shape, slice args). Never partially committed.                                                                     |
| `ColormapState`           | `src/colormap.ts`            | Converts hex/RGB colormap to a `Float32Array` and manages the 1-D `RGB16F` WebGL texture.                                                                                   |
| `ShaderProgram`           | `src/shader-program.ts`      | A compiled and linked WebGL program with cached uniform locations.                                                                                                          |
| `RenderContext`           | `src/zarr-mode.ts`           | Data object passed from `ZarrLayer.render()` to `mode.render()`. Contains GL context, matrix, uniforms, colormap texture, world offsets, and projection-specific data.      |
| `withDecodedChunkCaching` | `src/decoded-chunk-cache.ts` | zarrita store extension that memoises decoded chunks in a count-bounded LRU with de-duplicated in-flight requests.                                                          |
| `createHybridMesh`        | `src/mesh-reprojector.ts`    | Builds an adaptive + uniform Delaunay mesh for proj4 reprojection. Uses `@developmentseed/raster-reproject` for error-driven refinement and `delaunator` for triangulation. |
| `ProjectionTransformer`   | `src/projection-utils.ts`    | Forward/inverse converter between source CRS and Web Mercator or EPSG:4326. Created once from the proj4 string and cached.                                                  |

---

## Section 9: Fork-Specific Changes vs. Upstream

### PATCH[fill-override] — Config fillValue overrides zarr metadata

**Source:** `PATCH-NOTES.md`, grep tag `PATCH[fill-override]`

**When:** 2026-10-08

**Problem:** The Sentinel-5P CO dataset declares `fill_value: "NaN"` in v3 array metadata, but actual chunk data contains `9.969e+36` (the netCDF default `_FillValue`). Upstream only uses the zarr metadata fill value, so no-data pixels rendered as coloured output.

**Change sites:**

- `src/zarr-layer.ts`: New `_fillValueFromConfig` field stores the user-supplied `fillValue` separately from `_fillValue`. After `initializeMode()`, `(this.mode as UntiledMode).setConfigFillValue(this._fillValueFromConfig)` is called (line 609).
- `src/untiled-mode.ts`: New `configFillValue` field and `setConfigFillValue()` setter. Four fallback expressions in `fetchRegion`, `queryData`, etc., now prefer `this.configFillValue ?? currentLevel?.fillValue ?? desc.fill_value`.

**Revert:** `git grep "PATCH\[fill-override\]"`.

---

### PATCH[aeqd-false-easting] — Runtime detection of proj4js AEQD false-easting behavior

**Source:** `PATCH-NOTES.md`, grep tag `PATCH[aeqd-false-easting]`

**When:** 2026-10-08

**Problem:** Older proj4js returned AEQD inverse coordinates without applying `+x_0`/`+y_0` false-easting/northing, so the code added them manually. Newer proj4js includes them already, causing double-offset. Symptom: S5P Austria clicks projected to `srcX ≈ 11M` instead of the expected `~5M`, causing `sourceCRSToPixel` to clamp every result to `width-1`.

**Change site:**

- `src/projection-utils.ts`, `createWGS84ToSourceTransformer()`: At construction, project the projection centre `(lon_0, lat_0)` to EPSG:3857 and back; if the result already includes `x_0`/`y_0`, set `effX0 = effY0 = 0`. Otherwise keep manual addition. A try/catch falls back to the original behavior.

**Revert:** `git grep "PATCH\[aeqd-false-easting\]"`.

---

### EQUI7GRID Support — EPSG:27701–27707 auto-resolution

**Source:** `EQUI7GRID_CHANGES.md`

**Files:**

- `src/types.ts` — `CRS` union extended with `EPSG:27701`–`EPSG:27707`.
- `src/constants.ts` — `EQUI7GRID_PROJ4` record with hardcoded AEQD proj4 strings for all 7 continental zones; `EQUI7GRID_ZONES` map.
- `src/projection-utils.ts` — `resolveEqui7GridProj4(crs)` looks up the proj4 string from the constants map.
- `src/zarr-store.ts` — Constructor detects `/^EPSG:277(0[1-7])$/` and calls `resolveEqui7GridProj4()` to auto-populate `this.proj4` without requiring the user to supply the string.
- `README.md` — Documentation and usage examples.

This is entirely additive. No existing EPSG:4326/EPSG:3857 code paths are changed.

---

### computeTimeMean viewport clipping

**Source:** Commit `6af782ba` — "compute mean over viewport"

**File:** `src/untiled-mode.ts`, `computeTimeMean()`

**Change:** Added `viewportBounds` option (`src/zarr-mode.ts:121–145`). When provided, `computePixelBoundsFromGeometry()` converts the WGS84 viewport bounds to pixel indices in the dataset's native CRS. Only those pixels are fetched and averaged, then the result is NaN-padded back to the full level extent so the renderer can position the sub-region texture correctly using `pixelOffset`, `levelWidth`, `levelHeight` fields on `TimeMeanResult`.

**Why:** ERA5-Land at full global extent would exceed 100M elements; a typical viewport covers only a few thousand pixels.

---

_All claims above marked VERIFIED were confirmed by reading the referenced source file and line number. Claims marked INFERRED were derived from surrounding code context where the specific implementation detail was not directly read._
