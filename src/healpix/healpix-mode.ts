/**
 * HealpixMode — Phase 4 implementation: fixed-order HEALPix rendering.
 *
 * Renders all HEALPix chunks at a fixed order (default: highest order ≤ 5 from
 * the available levels) using one R32F texture + one mesh per chunk block.
 *
 * Data layout: each chunk is a 2^m × 2^m block inside one face.
 * Texture (tx, ty) holds the value at base + spread(tx) + (spread(ty) << 1).
 * Mesh covers the block's geographic extent via blockCornerAngNest.
 *
 * Relies on the existing renderer path: wgs84-ecef vertex shader + u_reproject=0
 * (linear UV) fragment shader. No new shader code.
 */

import * as zarr from 'zarrita'
import type { ZarrMode, RenderContext } from '../zarr-mode'
import type { ZarrRenderer } from '../zarr-renderer'
import type { ZarrStore } from '../zarr-store'
import type { CRS, LoadingStateCallback, MapLike, NormalizedSelector } from '../types'
import type { XYLimits } from '../map-utils'
import type { RenderableRegion } from '../renderable-region'
import { renderRegion } from '../renderable-region'
import {
  compact,
  blockCornerAngNest,
  unwrapLonAround,
} from './healpix-math'

// ---------------------------------------------------------------------------
// Mesh generation helpers
// ---------------------------------------------------------------------------

/** Number of vertex grid divisions per face mesh. */
const GRID_N = 16

/**
 * Build a (GRID_N+1)×(GRID_N+1) mesh for a HEALPix block covering
 * (x0, y0) .. (x0+blockSize, y0+blockSize) within `face` at `order`.
 *
 * Returns:
 *   wgs84Positions: Float64Array of [lon, lat] pairs in degrees, lon ∈ [-180, 180]
 *   texCoords:      Float64Array of [u, v] pairs in [0, 1]
 *   indices:        Uint32Array of triangle indices (2 triangles per quad)
 */
function buildFaceMesh(
  order: number,
  face: number,
  x0: number,
  y0: number,
  blockSize: number
): { wgs84Positions: Float64Array; texCoords: Float64Array; indices: Uint32Array } {
  const N = GRID_N
  const numVerts = (N + 1) * (N + 1)
  const wgs84Positions = new Float64Array(numVerts * 2)
  const texCoords = new Float64Array(numVerts * 2)

  // Compute all vertex positions. Faces 4 (JP=0, lon≈0°) and 6 (JP=4, lon≈180°)
  // straddle a meridian seam. Collect positions first, then unwrap longitude.
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const u = i / N
      const v = j / N
      const [lon, lat] = blockCornerAngNest(order, face, x0, y0, blockSize, u, v)
      const idx = j * (N + 1) + i
      wgs84Positions[idx * 2] = lon
      wgs84Positions[idx * 2 + 1] = lat
      texCoords[idx * 2] = u
      texCoords[idx * 2 + 1] = v
    }
  }

  // Unwrap longitudes to keep the mesh coherent: adjust each vertex to be
  // within 180° of the mesh centroid (u=0.5, v=0.5 vertex).
  const centerIdx = Math.floor(N / 2) * (N + 1) + Math.floor(N / 2)
  const refLon = wgs84Positions[centerIdx * 2]
  for (let k = 0; k < numVerts; k++) {
    wgs84Positions[k * 2] = unwrapLonAround(wgs84Positions[k * 2], refLon)
  }

  // Build triangle indices (two triangles per quad, CCW winding)
  const numTris = N * N * 2
  const indices = new Uint32Array(numTris * 3)
  let idx = 0
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const tl = j * (N + 1) + i
      const tr = tl + 1
      const bl = tl + (N + 1)
      const br = bl + 1
      indices[idx++] = tl
      indices[idx++] = bl
      indices[idx++] = tr
      indices[idx++] = tr
      indices[idx++] = bl
      indices[idx++] = br
    }
  }

  return { wgs84Positions, texCoords, indices }
}

/**
 * Encode lon/lat positions (degrees) into the [-1,1] absolute WGS84 space.
 * lon in [-180, 180] (after unwrapping); lat in [-90, 90].
 */
function encodeWgs84(wgs84Positions: Float64Array): Float32Array {
  const n = wgs84Positions.length / 2
  const out = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const lon = wgs84Positions[i * 2]
    const lat = wgs84Positions[i * 2 + 1]
    // Normalize lon: [-180,180] → [-1,1] (but lon may be outside [-180,180] after unwrap)
    // The shader does: normLon = vertex.x * 0.5 + 0.5; lonRad = (normLon-0.5)*2*PI
    // which maps vertex.x ∈ [-1,1] → normLon ∈ [0,1] → lon ∈ [-180,180].
    // For seam-crossing faces, lon may be in e.g. [-190, -170] or [170, 190].
    // The antimeridian split handles ±180 crossings via splitAntimeridianTriangles.
    // Here we just encode linearly using the global formula.
    out[i * 2] = ((lon + 180) / 360) * 2 - 1
    out[i * 2 + 1] = ((lat + 90) / 180) * 2 - 1
  }
  return out
}

/**
 * Detect if any mesh edge crosses the antimeridian (lon span > 180°).
 * Input: unwrapped lon values (may be outside [-180, 180]).
 */
function meshCrossesAntimeridian(wgs84Positions: Float64Array): boolean {
  let minLon = Infinity
  let maxLon = -Infinity
  for (let i = 0; i < wgs84Positions.length; i += 2) {
    const lon = wgs84Positions[i]
    if (lon < minLon) minLon = lon
    if (lon > maxLon) maxLon = lon
  }
  return maxLon - minLon > 180
}

// ---------------------------------------------------------------------------
// GPU resource helpers
// ---------------------------------------------------------------------------

/**
 * Build a 2D nside×nside Float32 texture from a 1D chunk array.
 * Texel (tx, ty) = chunkData[spread(tx) + (spread(ty) << 1)].
 * Divides by fixedDataScale to match the existing normalization convention.
 */
function buildHealpixTexture(
  chunkData: ArrayLike<number>,
  nside: number,
  fillValue: number | null,
  fixedDataScale: number
): Float32Array {
  const texData = new Float32Array(nside * nside)
  texData.fill(NaN)
  const ncells = nside * nside
  for (let i = 0; i < ncells && i < chunkData.length; i++) {
    const tx = compact(i)
    const ty = compact(i >> 1)
    let v = chunkData[i] as number
    if (fillValue !== null && v === fillValue) v = NaN
    texData[ty * nside + tx] = v / fixedDataScale
  }
  return texData
}

function uploadTexture(gl: WebGL2RenderingContext, data: Float32Array, size: number): WebGLTexture {
  const tex = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, size, size, 0, gl.RED, gl.FLOAT, data)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return tex
}

// ---------------------------------------------------------------------------
// HealpixMode
// ---------------------------------------------------------------------------

/** Per-block GPU resources for one rendered HEALPix chunk. */
interface BlockGpu {
  texture: WebGLTexture
  vertexBuffer: WebGLBuffer
  uvBuffer: WebGLBuffer
  indexBuffer: WebGLBuffer
  indexCount: number
  crossesAntimeridian: boolean
  region: RenderableRegion
}

export class HealpixMode implements ZarrMode {
  readonly isMultiscale = true

  private store: ZarrStore
  private variable: string
  private fixedDataScale: number
  private selector: NormalizedSelector
  private loadingCallback: LoadingStateCallback | undefined

  private gl: WebGL2RenderingContext | null = null

  // Rendered blocks (one per chunk at the target order)
  private blocks: BlockGpu[] = []

  // HEALPix params for the current render order
  private order: number
  private nside: number
  private chunkM: number    // log4 of chunk size; chunk covers 2^chunkM × 2^chunkM cells
  private chunkSize: number // = 4^chunkM cells per chunk

  constructor(
    store: ZarrStore,
    variable: string,
    selector: NormalizedSelector,
    fixedDataScale: number
  ) {
    this.store = store
    this.variable = variable
    this.selector = selector
    this.fixedDataScale = fixedDataScale

    // Phase 4: pick the highest available order ≤ 5
    const meta = store.healpixMeta
    const targetOrder = meta
      ? Math.max(...meta.orders.filter((o) => o <= 5), meta.orders[0])
      : 5
    this.order = targetOrder
    this.nside = 1 << this.order
    // Chunk size from store (shape[1] / 12 = ncells/12; at order ≤ 6, chunk = nside²)
    const desc = store.describe()
    const chunkCells = desc.chunks[1] ?? this.nside * this.nside
    // chunkM = log2(sqrt(chunkCells)) = log2(nside) for a full-face chunk
    this.chunkM = Math.round(Math.log2(Math.sqrt(chunkCells)))
    this.chunkSize = 4 ** this.chunkM
  }

  async initialize(): Promise<void> {
    this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
    try {
      await this._loadAndBuild()
    } finally {
      this.loadingCallback?.({ loading: false, metadata: false, chunks: false })
    }
  }

  private async _loadAndBuild(): Promise<void> {
    const meta = this.store.healpixMeta
    if (!meta) throw new Error('HealpixMode: store has no healpixMeta')

    const orderIdx = meta.orders.indexOf(this.order)
    if (orderIdx < 0) throw new Error(`HealpixMode: order ${this.order} not in store`)
    const levelPath = meta.levelPaths[orderIdx]

    // Open the zarr array for the target order and variable
    const arrayPath = `${levelPath}/${this.variable}`
    const array = await this.store.openArray(arrayPath)

    // Determine which dimension is 'time' and which is 'cell'
    // Shape is (time, ncells) → time index from selector, cell slice = all
    const dims = array.dimensionNames ?? []
    const timeIdx = dims.findIndex((d) => d === 'time' || d === 't')
    const selectedTime = this._resolveTimeIndex(timeIdx)

    // Number of blocks = ncells / chunkSize
    const ncells = this.nside * this.nside * 12
    const numBlocks = ncells / this.chunkSize

    // Fetch all blocks in parallel
    const sliceArgs: (number | zarr.Slice)[] = new Array(array.shape.length).fill(null)
    if (timeIdx >= 0) sliceArgs[timeIdx] = selectedTime
    const cellDimIdx = timeIdx === 0 ? 1 : 0

    const fetches = Array.from({ length: numBlocks }, (_, blockIdx) => {
      const start = blockIdx * this.chunkSize
      const end = start + this.chunkSize
      const args = [...sliceArgs]
      args[cellDimIdx] = zarr.slice(start, end)
      return zarr.get(array, args)
    })

    const results = await Promise.all(fetches)

    // Build GPU resources per block (deferred until first render when gl is available)
    // Store raw data for now; _buildGpu() will be called from update()
    this._rawBlocks = results.map((r, blockIdx) => ({
      blockIdx,
      data: r.data as Float32Array,
    }))
  }

  private _rawBlocks: { blockIdx: number; data: Float32Array }[] = []

  private _buildGpu(gl: WebGL2RenderingContext): void {
    // Clean up any existing GPU resources
    this._disposeBlocks(gl)

    const desc = this.store.describe()
    const fillValue = desc.fill_value

    for (const { blockIdx, data } of this._rawBlocks) {
      // Block geometry: each block is a 2^chunkM × 2^chunkM square inside one face
      const globalBlockInFace = blockIdx % (this.nside * this.nside / this.chunkSize)
      const face = Math.floor(blockIdx * this.chunkSize / (this.nside * this.nside))
      const blockSide = 1 << this.chunkM // = 2^chunkM cells along each face dimension

      // Block position in face: interleave the block index bits
      // For a full-face chunk (chunkM === order), x0=0, y0=0
      let x0 = 0
      let y0 = 0
      if (this.chunkM < this.order) {
        // Multiple blocks per face: use Morton decode of the block index within face
        const bx = compact(globalBlockInFace)
        const by = compact(globalBlockInFace >> 1)
        x0 = bx * blockSide
        y0 = by * blockSide
      }

      const { wgs84Positions, texCoords, indices } = buildFaceMesh(
        this.order,
        face,
        x0,
        y0,
        blockSide
      )

      const crossesAM = meshCrossesAntimeridian(wgs84Positions)

      // Encode vertices for the GPU
      const encodedPositions = encodeWgs84(wgs84Positions)
      const texCoordsF32 = new Float32Array(texCoords)

      // Build texture
      const texData = buildHealpixTexture(data, blockSide, fillValue, this.fixedDataScale)
      const texture = uploadTexture(gl, texData, blockSide)

      // Create vertex buffer
      const vertexBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, encodedPositions, gl.STATIC_DRAW)

      // Create UV buffer
      const uvBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, texCoordsF32, gl.STATIC_DRAW)

      // Create index buffer
      const indexBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

      // Identity wgs84Bounds: shader maps [-1,1] → [0,1] via vertex * 0.5 + 0.5
      const wgs84Bounds = { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }

      // mercatorBounds required by RenderableRegion but not used in wgs84-ecef path
      const mercatorBounds = { x0: 0, y0: 0, x1: 1, y1: 1 }

      const region: RenderableRegion = {
        texture,
        vertexBuffer,
        pixCoordBuffer: uvBuffer,
        indexBuffer,
        useIndexedMesh: true,
        vertexCount: indices.length,
        wgs84Bounds,
        mercatorBounds,
        latIsAscending: true,
        positionSpace: 'wgs84-ecef',
        sampleMode: 'linear',
        width: blockSide,
        height: blockSide,
        bandData: new Map(),
        bandTextures: new Map(),
        bandTexturesUploaded: new Set(),
        bandTexturesConfigured: new Set(),
      }

      this.blocks.push({
        texture,
        vertexBuffer,
        uvBuffer,
        indexBuffer,
        indexCount: indices.length,
        crossesAntimeridian: crossesAM,
        region,
      })
    }
  }

  private _disposeBlocks(gl: WebGL2RenderingContext): void {
    for (const b of this.blocks) {
      gl.deleteTexture(b.texture)
      gl.deleteBuffer(b.vertexBuffer)
      gl.deleteBuffer(b.uvBuffer)
      gl.deleteBuffer(b.indexBuffer)
    }
    this.blocks = []
  }

  private _resolveTimeIndex(timeIdx: number): number {
    if (timeIdx < 0) return 0
    const timeDim = this.store.describe().dimensions[timeIdx]
    const sel = timeDim ? this.selector[timeDim] : undefined
    if (!sel) return 0
    const v = sel.selected
    return typeof v === 'number' ? v : 0
  }

  update(_map: MapLike, gl: WebGL2RenderingContext): void {
    if (this.gl !== gl) {
      this.gl = gl
    }
    // Build GPU resources on first update when gl is available and data is loaded
    if (this._rawBlocks.length > 0 && this.blocks.length === 0) {
      this._buildGpu(gl)
    }
  }

  render(renderer: ZarrRenderer, context: RenderContext): void {
    const gl = context.gl
    if (this.blocks.length === 0) return

    const isGlobe = context.isGlobe ?? false

    const shaderProgram = renderer.getProgram(
      context.shaderData,
      context.customShaderConfig,
      !!context.mapbox,
      true,  // useWgs84
      isGlobe // useDirectEcef
    )

    renderer.applyCommonUniforms(
      shaderProgram,
      context.colormapTexture,
      context.uniforms,
      context.customShaderConfig,
      context.projectionData,
      context.mapbox,
      context.matrix,
      false
    )

    for (const block of this.blocks) {
      const region = block.region
      // Switch to flat (wgs84) or globe (wgs84-ecef) path
      region.positionSpace = isGlobe ? 'wgs84-ecef' : 'wgs84'
      renderRegion(gl, shaderProgram, region, context.worldOffsets, context.customShaderConfig)
    }
  }

  dispose(gl: WebGL2RenderingContext | WebGLRenderingContext): void {
    this._disposeBlocks(gl as WebGL2RenderingContext)
    this._rawBlocks = []
  }

  async setSelector(selector: NormalizedSelector): Promise<void> {
    this.selector = selector
    // Phase 4: re-fetch on selector change (Phase 5 will add debouncing)
    if (this.gl) {
      this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
      try {
        await this._loadAndBuild()
        this._buildGpu(this.gl)
      } finally {
        this.loadingCallback?.({ loading: false, metadata: false, chunks: false })
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  onProjectionChange(_isGlobe: boolean): void {
    // isGlobe is read at render time from context.isGlobe
  }

  setLoadingCallback(callback: LoadingStateCallback | undefined): void {
    this.loadingCallback = callback
  }

  getCRS(): CRS {
    return 'EPSG:4326'
  }

  getXYLimits(): XYLimits | null {
    return null
  }

  getMaxLevelIndex(): number {
    return 0
  }

  getLevels(): string[] {
    return this.store.healpixMeta?.levelPaths ?? []
  }
}
