# HEALPix pipeline walkthrough

Audience: you know the HEALPix grid (12 faces, nested ids, orders) but are new to
TypeScript and WebGL.

---

## 1. Pipeline — one page

```
App calls map.addLayer(zarrLayer)
  │
  ▼  zarr-layer.ts:511  onAdd
  │  Store the WebGL context; create ZarrRenderer and ZarrStore.
  │
  ▼  zarr-store.ts:493  _loadMetadata
  │  Fetch root .zattrs / .zmetadata; run _detectHealpix.
  │  Set multiscaleType = 'healpix', populate healpixMeta.
  │
  ▼  zarr-layer.ts:581  initializeMode
  │  Inspect multiscaleType; construct HealpixMode.
  │
  ▼  healpix-mode.ts:286  initialize → _loadAndBuild
  │  Open the zarr array; fetch all chunk slices with Promise.all.
  │  Store raw Float32Arrays in rawBlocks.
  │
  ▼  (data has arrived — next prerender triggers _buildGpu)
  │
  ▼  zarr-layer.ts:737  prerender  →  healpix-mode.ts:506  update
  │  Detect that rawBlocks is ready; call _buildGpu.
  │
  ▼  healpix-mode.ts:394  _buildGpu  (once per time step)
  │  For each of the 12 blocks:
  │    healpix-mode.ts:96    buildBlockMesh  → geometry + wgs84Bounds
  │    healpix-mode.ts:174   buildHealpixTexture  → Float32Array (2-D)
  │    healpix-mode.ts:191   uploadTexture  → WebGLTexture
  │    healpix-mode.ts:433   construct RenderableRegion
  │
  ▼  zarr-layer.ts:748  render  (every frame)
  │  Build RenderContext (matrix, uniforms, colormapTexture, worldOffsets).
  │  Call mode.render.
  │
  ▼  healpix-mode.ts:513  render
  │  gl.useProgram; applyCommonUniforms; loop over 12 blocks:
  │    renderable-region.ts:77  renderRegion → gl.drawElements
  │
  ▼  Coloured pixels on screen
```

---

## 2. A. Once: layer added through data fetch

TypeScript notes (see also §6): *class* — a blueprint with data + behaviour; *interface* — a named type contract, erased at build time; *async/Promise* — `await` pauses a function until a future value arrives; *private* — only callable inside its own class.

### onAdd — `zarr-layer.ts:511`

Called by the map framework the moment the layer is registered.
Stores the WebGL context, creates `ZarrRenderer` (the GPU helper) and
`ZarrStore` (the zarr metadata + array opener).
Starts `_onAddAsync` in the background so the map does not block.

### ZarrStore._loadMetadata — `zarr-store.ts:493`

Fetches root group attributes (`.zattrs` or `.zmetadata`), calls
`_detectHealpix`, then `_loadSpatialMetadata`. For HEALPix that last
function returns immediately with extent `[-180,180,-90,90]` — there are no
lat/lon coordinate arrays (`zarr-store.ts:629`).

### _detectHealpix — `zarr-store.ts:869`

Tries three patterns in order; stops at the first match.

| Pattern | Trigger | Example store |
|---|---|---|
| 1 — root dggs | root `.zattrs` has `dggs.name === "healpix"` | `timeseries.zarr` |
| 2 — CF CRS variable | a sibling scalar array has `grid_mapping_name === "healpix"` and `healpix_nside` | CF-convention stores |
| 3 — multiscales.layout | root has a `multiscales.layout` array whose entries carry a `dggs` field, confirmed by opening the first level group | `pyramid.zarr` |

On success sets `multiscaleType = 'healpix'` and populates
`healpixMeta` (`HealpixMeta` interface: `orders[]`, `levelPaths[]`).
Throws clearly for RING indexing or out-of-range nside.

### initializeMode — `zarr-layer.ts:581`

Reads `desc.multiscaleType`; when `'healpix'` (line 594) constructs
`HealpixMode` with the store, variable name, selector, fixedDataScale,
and the optional `gridN` mesh-density option.

### HealpixMode constructor — `healpix-mode.ts:259`

Sets `gridN` (default 16, `DEFAULT_GRID_N` at line 35) which controls mesh
vertex density per block.

Order selection (lines 274–283): collects the available orders from
`healpixMeta.orders`, keeps those ≤ 5 (Phase 4 limit), picks the highest.
If none qualify, falls back to `orders[0]`.
Throws if the chosen order exceeds 13 (beyond that, nside > 8192 and cell
count exceeds ~800 M, which would be impractical).
Sets `nside = 1 << order`.

### initialize → _loadAndBuild — `healpix-mode.ts:286 / 295`

`initialize` creates an `AbortController` and calls `_loadAndBuild`, which:

1. Resolves the array path from `healpixMeta.levelPaths[orderIdx]`.
2. Opens the array; validates float dtype.
3. Finds the cell dimension by name (`'cell'`, `'cells'`, `'ncells'`, `'cix'`,
   `'ipix'`) or falls back to the dimension whose size equals `12 * nside²`.
4. Checks that `chunkCells` is a power-of-4 (so each chunk is a 2^m × 2^m
   Morton square).
5. Resolves the time index; handles `type:'value'` selectors via
   `_resolveTimeIndex` (line 471).
6. Fires all chunk fetches simultaneously with `Promise.all` (line 384).
   Each result is a `Float32Array` plus `blockSide = 1 << chunkM`.

Stores results as `rawBlocks`; nothing GPU-related happens yet.

---

## 3. B. First frame after data arrives

GPU terms (see also §6): *Float32Array* — raw 32-bit floats passed directly to the GPU; *texture* — a 2-D array on the GPU, addressed by (U,V) ∈ [0,1]²; *buffer* — flat GPU memory for vertices, UVs, or indices; *shader* — a program that runs on every vertex or pixel.

### prerender / update — `zarr-layer.ts:737` / `healpix-mode.ts:506`

`prerender` is called by the map before each render.
It calls `mode.update`, which checks whether `rawBlocks` has arrived and
`_buildGpu` has not yet run. When both conditions hold, it calls `_buildGpu`.

### _buildGpu — `healpix-mode.ts:394`

Loops over `rawBlocks`. For each block:

**Compute block position within its face** (lines 400–410).
`blocksPerFace = nside² / chunkSize`.
`face = floor(blockIdx * chunkSize / nside²)`.
When `chunkM < order` (multiple blocks per face), the block's top-left
cell coordinates within the face are:
`x0 = compact(globalBlockInFace) * blockSide`
`y0 = compact(globalBlockInFace >> 1) * blockSide`
where `compact` (healpix-math.ts:26) extracts alternating bits to undo
Morton interleaving.
When `chunkM == order` (one block = one face, e.g. pyramid.zarr at order 5),
`x0 = y0 = 0`.

**buildBlockMesh** — `healpix-mode.ts:96`

Receives: `order, face, x0, y0, blockSide, gridN`.

Creates a `(gridN+1) × (gridN+1)` vertex grid.
Each vertex at grid position `(i, j)` maps to fractional block coordinates
`u = i/gridN`, `v = j/gridN`.
Calls `blockCornerAngNest` (healpix-math.ts:174) for each vertex to get
(lon°, lat°) in [0, 360).

`blockCornerAngNest` calls `_fxyToLonLat` (healpix-math.ts:38), which is
the HEALPix projection formula: equatorial belt uses `z = 8Y/(3π)`;
polar regions use the compressed `s`-parameter formula.
Returns raw longitudes in [0, 360). No unwrapping is done inside this
function.

After computing all vertex longitudes, `detectAntimeridian`
(healpix-mode.ts:43) is called on the flat `rawLons` array.
It sorts the values, finds the largest gap, and returns
`crossesAntimeridian = true` when that gap is below 270°
(i.e. the data spans more than 90° of longitude, which only face 6 does
at nside ≥ 2). `unwrapLonAround` (healpix-math.ts:203) is **not** called
in the current `buildBlockMesh`; antimeridian handling is delegated
entirely to `splitAntimeridianTriangles`.

Passes raw positions to **splitAntimeridianTriangles**
(mesh-reprojector.ts:227).
Receives: `Float64Array` of (lon, lat) pairs in any range, UV coords,
triangle index list, and the antimeridian flag.
Normalises longitudes internally; splits any triangle that straddles ±180°
into two. Returns new `{positions, texCoords, indices, wgs84Bounds}`.

Passes positions to **encodeAbsoluteWgs84** (mesh-reprojector.ts:138).
Receives: `Float64Array` of normalised (lon, lat) pairs plus `minLon` and
the crossing flag.
Encodes positions so the vertex shader can apply a simple scale+shift to
map them into clip space. Returns `Float32Array`.

Both functions were private to mesh-reprojector.ts before Phase 4;
the Phase 4 commit exported them (along with `normalizeLon180` and
`SplitResult`) so healpix-mode.ts could import them.

Returns `{positions, texCoords, indices, wgs84Bounds}` to `_buildGpu`.

**buildHealpixTexture** — `healpix-mode.ts:174`

Receives: flat `Float32Array` of `chunkSize` values, `blockSide`, fill value.

Creates a `blockSide × blockSide` output array.
For each position `i` in the flat chunk, calls `compact(i)` to get column
`tx` and `compact(i >> 1)` to get row `ty`, then writes
`texData[ty * blockSide + tx] = data[i]`.
This is the Morton-to-2D reshape: adjacent cells in the NESTED numbering
map to spatially nearby texels.
Applies `fixedDataScale` if set. Returns `Float32Array`.

**uploadTexture** — `healpix-mode.ts:191`

Uploads the Float32Array to the GPU as an `R32F` texture (one 32-bit float
per texel). Uses `NEAREST` filtering so no blending occurs between cells.
Returns a `WebGLTexture` handle.

**GPU buffers and RenderableRegion** (lines 419–453)

Uploads positions, UV coords, and indices to three separate GPU buffers
with `gl.bufferData`.
Constructs a `RenderableRegion` with `positionSpace: 'wgs84-ecef'`
(signals the vertex shader that coordinates are in degrees, not Mercator)
and `sampleMode: 'linear'`.
Pushes the result onto `this.blocks`.

---

## 4. C. Every frame

*uniform*: a CPU value that is constant for an entire draw call; *draw call*: one GPU instruction that rasterises a set of triangles (see §6).

### ZarrLayer.render — `zarr-layer.ts:748`

Called by the map framework every frame.
Calls `resolveProjectionParams` to extract the projection matrix, shader
data, and optional globe parameters from the map's internal state.
Assembles a `RenderContext` (lines 815–841):
- `gl`: the WebGL2 context
- `matrix`: the current projection matrix
- `uniforms`: clim, opacity, fillValue, scaleFactor, offset, fixedDataScale
- `colormapTexture`: GPU texture for colour lookup
- `worldOffsets`: list of x-offsets (0, ±1) for antimeridian copies
- `isGlobe`: whether the map is in globe mode

Calls `mode.render(this.renderer, context)` at line 843.

### HealpixMode.render — `healpix-mode.ts:513`

*shader program*: a compiled vertex + fragment shader pair, identified by an opaque GPU handle.

1. `renderer.getProgram(...)` — retrieves or compiles the program for this projection variant.
2. `renderer.gl.useProgram(shaderProgram.program)` — activates it. Must precede any uniform call; omitting it causes "UniformLocation is not from the current active Program".
3. `renderer.applyCommonUniforms(...)` — sets clim, colormap, opacity, matrix.
4. Loop over blocks: set `positionSpace` (`'wgs84-ecef'` or `'wgs84'`), call `renderRegion` (renderable-region.ts:77).

`renderRegion` binds the data texture to `TEXTURE0`, the vertex/UV/index
buffers, and calls `gl.drawElements` — one draw call per block.
The fragment shader reads the R32F texel, normalises it with clim, and
looks up the colour in the colormap texture on `TEXTURE1`.

---

## 5. Tracing cell 93 at order 5

Computed by running the TypeScript functions directly. All numbers verified.

**Setup**: order = 5, nside = 32, cell count per face = 1 024.
pyramid.zarr uses chunkM = 5, so chunkSize = 4⁵ = 1 024 (one chunk per face).

**Step 1 — face and local index**

```
face  = 93 >> (2×5) = 93 >> 10 = 0        (north-polar face 0)
local = 93 & 1023             = 93
```

**Step 2 — Morton decode** (`compact`, healpix-math.ts:26)

```
93 binary: 0001011101
compact(93)      → ix = 15   (picks even-position bits)
compact(93 >> 1) → iy =  2
```

**Step 3 — fractional face coordinates** (+0.5 centres on the cell)

```
fx = (15 + 0.5) / 32 = 0.484375
fy = ( 2 + 0.5) / 32 = 0.078125
```

**Step 4 — lon/lat of cell centre** (`_fxyToLonLat`, healpix-math.ts:38)

Face 0: JP[0] = 1, JR[0] = 2.

```
Xc = 1 × π/4 = 0.785 rad
Yc = (3−2) × π/4 = 0.785 rad

X = 0.785 + π/4 × (0.484 − 0.078) = 1.104 rad
Y = 0.785 − π/4 + π/4 × (0.484 + 0.078) = 0.442 rad

|Y| = 0.442 ≤ π/4 = 0.785  → equatorial formula
z   = 8 × 0.442 / (3π)     = 0.375
lon = X = 1.104 rad         → 63.28°
lat = arcsin(0.375)         → 22.02°
```

Cell 93 is centred at **lon = 63.28°, lat = 22.02°**.

**Step 5 — texture UV** (blockIdx = 0, posInBlock = 93, blockSide = 32)

```
ix_b = compact(93) = 15,  iy_b = compact(46) = 2
U = (15 + 0.5) / 32 = 0.484
V = ( 2 + 0.5) / 32 = 0.078
```

Fragment shader samples the data texture at (U, V) = (0.484, 0.078).

**Step 6 — surrounding mesh vertices** (gridN = 16)

```
grid cell: i = floor(0.484 × 16) = 7,  j = floor(0.078 × 16) = 1
```

Four corners from `blockCornerAngNest`:

| corner | u | v | lon° | lat° |
|---|---|---|---|---|
| bottom-left  | 0.4375 | 0.0625 | 61.88 | 19.47 |
| bottom-right | 0.5000 | 0.0625 | 64.69 | 22.02 |
| top-left     | 0.4375 | 0.1250 | 59.06 | 22.02 |
| top-right    | 0.5000 | 0.1250 | 61.88 | 24.62 |

The two triangles (bottom-left, bottom-right, top-left) and
(bottom-right, top-right, top-left) cover the screen region around
the cell centre. The GPU interpolates UV across each triangle, so every
screen pixel within the mesh samples the right texel.

---

## 6. Glossary

| Term | First defined | Meaning |
|---|---|---|
| `async` / `Promise` | §2 A | An async function starts work and returns a Promise (a future value). `await` suspends the caller until the Promise resolves. |
| `class` | §2 A | A blueprint bundling data fields and methods, instantiated with `new`. |
| `interface` | §2 A | A named type contract, erased at build time; no runtime object is created. |
| `private` | §2 A | A method or field accessible only within the class that declares it. |
| `Float32Array` | §3 B | A fixed-length array of 32-bit floats stored as a raw byte buffer; passed directly to WebGL. |
| texture | §3 B | A 2-D array of values on the GPU, addressed by (U, V) coordinates in [0, 1]². |
| buffer | §3 B | A flat block of GPU memory, used for vertex positions, UV coords, or triangle indices. |
| shader | §4 C | A small program compiled onto the GPU. The vertex shader positions each triangle corner; the fragment shader computes each pixel's colour. |
| uniform | §4 C | A scalar or matrix value that is constant across an entire draw call, set by CPU code before drawing. |
| draw call | §4 C | A single GPU instruction (`gl.drawElements`) that rasterises a set of triangles using the currently bound buffers and shader. |
