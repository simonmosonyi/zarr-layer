/**
 * HealpixMode — Phase 4: fixed-order HEALPix rendering.
 *
 * Renders all NESTED HEALPix chunk blocks at a fixed order using one R32F
 * texture + one mesh per block. The mesh UV coordinates map directly to the
 * 2D Morton-decoded texture (u_reproject = 0, linear UV).
 *
 * Antimeridian: face 6 (JP[6]=4, centre lon≈180°) straddles ±180°. The mesh
 * is built in [0,360) longitude, then passed through splitAntimeridianTriangles
 * (which normalises internally) and encodeAbsoluteWgs84. The existing
 * worldOffsets loop in renderRegion renders the right-side triangles (x > 1) at
 * the correct world offset automatically — no double-draw needed.
 */

import * as zarr from 'zarrita'
import type { ZarrMode, RenderContext } from '../zarr-mode'
import type { ZarrRenderer } from '../zarr-renderer'
import type { ZarrStore } from '../zarr-store'
import type {
  CRS,
  LoadingStateCallback,
  MapLike,
  NormalizedSelector,
} from '../types'
import type { XYLimits } from '../map-utils'
import type { RenderableRegion } from '../renderable-region'
import { renderRegion } from '../renderable-region'
import {
  normalizeLon180,
  splitAntimeridianTriangles,
  encodeAbsoluteWgs84,
} from '../mesh-reprojector'
import { compact, blockCornerAngNest } from './healpix-math'

// ---------------------------------------------------------------------------
// Block mesh generation
// ---------------------------------------------------------------------------

/** Default vertex grid divisions per block. Overridable via constructor option. */
const DEFAULT_GRID_N = 16

/**
 * Detect antimeridian crossing from an array of lon values (any range).
 * Returns { crossesAntimeridian, minLon, maxLon } matching the convention
 * used by encodeAbsoluteWgs84 (minLon = start of data on the "positive" side
 * when crossing; raw lons may be outside [-180,180)).
 */
function detectAntimeridian(rawLons: number[]): {
  crossesAntimeridian: boolean
  minLon: number
  maxLon: number
} {
  const lons = rawLons.map(normalizeLon180).sort((a, b) => a - b)
  if (lons.length === 0)
    return { crossesAntimeridian: false, minLon: -180, maxLon: 180 }

  let minLon = lons[0]
  let maxLon = lons[lons.length - 1]
  const lonCoverage = maxLon - minLon
  let crossesAntimeridian = false

  if (lonCoverage > 0) {
    let maxGap = 0
    let gapEndIdx = 0
    for (let i = 0; i < lons.length - 1; i++) {
      const gap = lons[i + 1] - lons[i]
      if (gap > maxGap) {
        maxGap = gap
        gapEndIdx = i + 1
      }
    }
    const wrapGap = lons[0] + 360 - lons[lons.length - 1]
    // Use (360 - maxGap) as the true arc covered by data, not lonCoverage.
    // For antimeridian faces, normalized lons span [-180, 180] so lonCoverage ≈ 360°
    // even though the real arc is small; (360 - maxGap) gives the correct arc size.
    //
    // FP artifact guard: face-boundary vertices may compute lon = π − ε, which
    // normalizeLon180 maps to ≈ +180° instead of −180°. This creates a spurious
    // large gap ending near +180°. Genuine antimeridian crossings start their
    // positive-side data well below 180° (around 90°–150° for face 6).
    if (wrapGap < maxGap && 360 - maxGap < 270 && lons[gapEndIdx] < 170) {
      crossesAntimeridian = true
      minLon = lons[gapEndIdx]
      maxLon = lons[gapEndIdx - 1]
    }
  }
  if (crossesAntimeridian && minLon >= 180) {
    minLon -= 360
    if (minLon <= maxLon) crossesAntimeridian = false
  }
  return { crossesAntimeridian, minLon, maxLon }
}

/**
 * Build a (gridN+1)×(gridN+1) mesh for the HEALPix block at face `face`,
 * block-local origin (x0, y0), block size `blockSize` cells, at `order`.
 *
 * Returns:
 *   positions:  Float32Array of encoded WGS84 vertex positions ([-1,1] range)
 *   texCoords:  Float32Array of UV pairs [0,1]
 *   indices:    Uint32Array of triangle indices
 *   wgs84Bounds: identity bounds for shader ({0,0,1,1})
 *   crossesAntimeridian: true if the block straddles ±180°
 */
export function buildBlockMesh(
  order: number,
  face: number,
  x0: number,
  y0: number,
  blockSize: number,
  gridN: number
): {
  positions: Float32Array
  texCoords: Float32Array
  indices: Uint32Array
  wgs84Bounds: { lon0: number; lat0: number; lon1: number; lat1: number }
  crossesAntimeridian: boolean
} {
  const numVerts = (gridN + 1) * (gridN + 1)
  const rawPositions = new Float64Array(numVerts * 2) // [lon,lat] in [0,360)
  const rawTexCoords = new Float64Array(numVerts * 2)
  const rawLons: number[] = []

  for (let j = 0; j <= gridN; j++) {
    for (let i = 0; i <= gridN; i++) {
      const u = i / gridN
      const v = j / gridN
      const [lon, lat] = blockCornerAngNest(
        order,
        face,
        x0,
        y0,
        blockSize,
        u,
        v
      )
      const idx = j * (gridN + 1) + i
      rawPositions[idx * 2] = lon
      rawPositions[idx * 2 + 1] = lat
      rawTexCoords[idx * 2] = u
      rawTexCoords[idx * 2 + 1] = v
      if (Number.isFinite(lon)) rawLons.push(lon)
    }
  }

  // Build quad triangles (CCW winding)
  const numTris = gridN * gridN * 2
  const rawIndices = new Uint32Array(numTris * 3)
  let idx = 0
  for (let j = 0; j < gridN; j++) {
    for (let i = 0; i < gridN; i++) {
      const tl = j * (gridN + 1) + i
      const tr = tl + 1
      const bl = tl + (gridN + 1)
      const br = bl + 1
      rawIndices[idx++] = tl
      rawIndices[idx++] = bl
      rawIndices[idx++] = tr
      rawIndices[idx++] = tr
      rawIndices[idx++] = bl
      rawIndices[idx++] = br
    }
  }

  const { crossesAntimeridian, minLon } = detectAntimeridian(rawLons)

  // splitAntimeridianTriangles normalises lons internally; it handles any lon range.
  const splitResult = splitAntimeridianTriangles(
    rawPositions,
    rawTexCoords,
    rawIndices,
    crossesAntimeridian || Math.max(...rawLons) - Math.min(...rawLons) >= 180
  )

  const positions = encodeAbsoluteWgs84(
    splitResult.positions,
    minLon,
    crossesAntimeridian
  )
  // Identity bounds: shader maps [-1,1] → [0,1] via vertex * 0.5 + 0.5
  const wgs84Bounds = { lon0: 0, lat0: 0, lon1: 1, lat1: 1 }

  return {
    positions,
    texCoords: new Float32Array(splitResult.texCoords),
    indices: splitResult.indices,
    wgs84Bounds,
    crossesAntimeridian,
  }
}

// ---------------------------------------------------------------------------
// Texture building
// ---------------------------------------------------------------------------

/**
 * Build a 2D `size × size` R32F texture Float32Array from a 1D NESTED chunk.
 * Texel (tx, ty) = chunk[compact(i) where spread(tx)+spread(ty)<<1 = i] / fixedDataScale.
 * Morton decode: tx = compact(i), ty = compact(i >> 1).
 */
export function buildHealpixTexture(
  chunkData: ArrayLike<number>,
  size: number,
  fillValue: number | null,
  fixedDataScale: number
): Float32Array {
  const texData = new Float32Array(size * size).fill(NaN)
  for (let i = 0; i < size * size && i < chunkData.length; i++) {
    const tx = compact(i)
    const ty = compact(i >> 1)
    let v = chunkData[i] as number
    if (fillValue !== null && v === fillValue) v = NaN
    texData[ty * size + tx] = v / fixedDataScale
  }
  return texData
}

function uploadTexture(
  gl: WebGL2RenderingContext,
  data: Float32Array,
  size: number
): WebGLTexture {
  const tex = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R32F,
    size,
    size,
    0,
    gl.RED,
    gl.FLOAT,
    data
  )
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return tex
}

// ---------------------------------------------------------------------------
// GPU resource struct
// ---------------------------------------------------------------------------

interface BlockGpu {
  texture: WebGLTexture
  vertexBuffer: WebGLBuffer
  uvBuffer: WebGLBuffer
  indexBuffer: WebGLBuffer
  region: RenderableRegion
}

// ---------------------------------------------------------------------------
// HealpixMode
// ---------------------------------------------------------------------------

export interface HealpixModeOptions {
  /** Vertex grid divisions per block side. Default 16. */
  gridN?: number
}

/** Per-block raw data before GPU upload. */
interface RawBlock {
  blockIdx: number
  data: Float32Array
  /** block-local chunk size in cells along one face dimension (2^chunkM) */
  blockSide: number
}

export class HealpixMode implements ZarrMode {
  readonly isMultiscale = true

  private store: ZarrStore
  private variable: string
  private fixedDataScale: number
  private selector: NormalizedSelector
  private loadingCallback: LoadingStateCallback | undefined
  private gridN: number

  private gl: WebGL2RenderingContext | null = null
  private blocks: BlockGpu[] = []
  private rawBlocks: RawBlock[] = []

  // HEALPix params for the current render order (set in initialize, before _loadAndBuild)
  private order: number
  private nside: number
  private chunkM = 0
  private chunkSize = 0

  // Selector version for cancellation of in-flight reloads
  private selectorVersion = 0

  constructor(
    store: ZarrStore,
    variable: string,
    selector: NormalizedSelector,
    fixedDataScale: number,
    options: HealpixModeOptions = {}
  ) {
    this.store = store
    this.variable = variable
    this.selector = selector
    this.fixedDataScale = fixedDataScale
    this.gridN = options.gridN ?? DEFAULT_GRID_N

    // Pick highest available order ≤ 5 for Phase 4 fixed rendering.
    // Orders > 13 are rejected (nside > 8192, 12*4^13 ≈ 800M cells — impractical).
    const meta = store.healpixMeta
    const eligible = meta ? meta.orders.filter((o) => o <= 5 && o <= 13) : []
    this.order =
      eligible.length > 0 ? Math.max(...eligible) : meta?.orders[0] ?? 5
    if (this.order > 13) {
      throw new Error(
        `HealpixMode: order ${this.order} exceeds maximum supported order 13 ` +
          `(nside=${1 << this.order}, ~${Math.round(
            (12 * 4 ** this.order) / 1e6
          )}M cells).`
      )
    }
    this.nside = 1 << this.order
  }

  async initialize(): Promise<void> {
    this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
    try {
      await this._loadAndBuild()
    } finally {
      this.loadingCallback?.({ loading: false, metadata: false, chunks: false })
    }
  }

  private async _loadAndBuild(signal?: AbortSignal): Promise<void> {
    const meta = this.store.healpixMeta
    if (!meta) throw new Error('HealpixMode: store has no healpixMeta')

    const orderIdx = meta.orders.indexOf(this.order)
    if (orderIdx < 0)
      throw new Error(`HealpixMode: order ${this.order} not in store`)
    const levelPath = meta.levelPaths[orderIdx]

    const arrayPath =
      levelPath === '.' ? this.variable : `${levelPath}/${this.variable}`
    const array = await this.store.openArray(arrayPath)
    if (signal?.aborted) return

    // Validate dtype
    const dtype = (array.dtype as string) ?? ''
    if (!dtype.includes('f')) {
      throw new Error(
        `HealpixMode: expected float array, got dtype '${dtype}'. ` +
          'Only float32 (or float64, converted) is supported.'
      )
    }

    // Find cell dimension by name or by size (12 * nside²)
    const dims = array.dimensionNames ?? []
    const ncellsExpected = 12 * this.nside * this.nside
    const cellNames = new Set(['cell', 'cells', 'ncells', 'cix', 'ipix'])
    let cellDimIdx = dims.findIndex((d) => cellNames.has(d))
    if (cellDimIdx < 0) {
      // Fall back: find dimension whose size equals ncells
      cellDimIdx = array.shape.findIndex((s) => s === ncellsExpected)
    }
    if (cellDimIdx < 0) {
      throw new Error(
        `HealpixMode: cannot find cell dimension in [${dims.join(', ')}]. ` +
          `Expected a dimension of size ${ncellsExpected}.`
      )
    }

    // Get chunk size from this actual array
    const chunkCells = array.chunks[cellDimIdx]
    if (chunkCells <= 0 || (chunkCells & (chunkCells - 1)) !== 0) {
      throw new Error(
        `HealpixMode: chunk size along cell dim must be a power of 2, got ${chunkCells}`
      )
    }
    // chunkCells must be a power of 4 (4^m)
    const chunkM = Math.round(Math.log2(Math.sqrt(chunkCells)))
    if (4 ** chunkM !== chunkCells) {
      throw new Error(
        `HealpixMode: chunk size ${chunkCells} is not a power of 4 (4^m). ` +
          'HEALPix NESTED blocks require 4^m cells.'
      )
    }
    this.chunkM = chunkM
    this.chunkSize = chunkCells

    // Indexing scheme check
    const dggs = (array.attrs as Record<string, unknown>)?.dggs as
      | Record<string, unknown>
      | undefined
    const scheme = (dggs?.indexing_scheme as string | undefined) ?? 'nested'
    if (scheme === 'ring') {
      throw new Error(
        'HealpixMode: RING indexing is not supported — only NESTED. ' +
          'Re-encode the data with hp.reorder(arr, r2n=True).'
      )
    }

    // Resolve time index (handle type:'value' via coordinate lookup)
    const timeDimIdx = dims.findIndex(
      (d) => d !== dims[cellDimIdx] && !cellNames.has(d)
    )
    const timeDim = dims[timeDimIdx] ?? 'time'
    const selectedTime = await this._resolveTimeIndex(timeDim, signal)
    if (signal?.aborted) return

    const numBlocks = ncellsExpected / this.chunkSize
    const sliceArgs: (number | zarr.Slice | null)[] = new Array(
      array.shape.length
    ).fill(null)
    if (timeDimIdx >= 0) sliceArgs[timeDimIdx] = selectedTime

    const fetches = Array.from({ length: numBlocks }, (_, blockIdx) => {
      const start = blockIdx * this.chunkSize
      const end = start + this.chunkSize
      const args = [...sliceArgs]
      args[cellDimIdx] = zarr.slice(start, end)
      return zarr
        .get(array, args, signal ? { signal } : undefined)
        .then((r) => ({
          blockIdx,
          raw: r.data as ArrayLike<number>,
          blockSide: 1 << this.chunkM,
        }))
    })

    const results = await Promise.all(fetches)
    if (signal?.aborted) return

    this.rawBlocks = results.map(({ blockIdx, raw, blockSide }) => ({
      blockIdx,
      data: raw instanceof Float32Array ? raw : new Float32Array(raw),
      blockSide,
    }))
  }

  private _buildGpu(gl: WebGL2RenderingContext): void {
    this._disposeBlocks(gl)

    const desc = this.store.describe()
    const fillValue = desc.fill_value

    for (const { blockIdx, data, blockSide } of this.rawBlocks) {
      const blocksPerFace = (this.nside * this.nside) / this.chunkSize
      const globalBlockInFace = blockIdx % blocksPerFace
      const face = Math.floor(
        (blockIdx * this.chunkSize) / (this.nside * this.nside)
      )

      let x0 = 0
      let y0 = 0
      if (this.chunkM < this.order) {
        x0 = compact(globalBlockInFace) * blockSide
        y0 = compact(globalBlockInFace >> 1) * blockSide
      }

      const { positions, texCoords, indices, wgs84Bounds } = buildBlockMesh(
        this.order,
        face,
        x0,
        y0,
        blockSide,
        this.gridN
      )

      const texData = buildHealpixTexture(
        data,
        blockSide,
        fillValue,
        this.fixedDataScale
      )
      const texture = uploadTexture(gl, texData, blockSide)

      const vertexBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW)

      const uvBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, texCoords, gl.STATIC_DRAW)

      const indexBuffer = gl.createBuffer()!
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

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

      this.blocks.push({ texture, vertexBuffer, uvBuffer, indexBuffer, region })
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

  /**
   * Resolve a time-dimension selector value to a 0-based array index.
   * Handles type:'value' by scanning the coordinate array if present.
   */
  private async _resolveTimeIndex(
    timeDim: string,
    signal?: AbortSignal
  ): Promise<number> {
    const sel = this.selector[timeDim]
    if (!sel) return 0
    const v = sel.selected
    const idx = typeof v === 'number' ? v : 0
    if (sel.type !== 'value') return idx

    // type:'value' — look for a coordinate array named timeDim
    try {
      const meta = this.store.healpixMeta
      const levelPath = meta?.levelPaths[meta.orders.indexOf(this.order)] ?? ''
      const coordPath = levelPath === '.' ? timeDim : `${levelPath}/${timeDim}`
      const coordArr = await this.store.openArray(coordPath)
      if (signal?.aborted) return 0
      const result = (await zarr.get(
        coordArr,
        [null],
        signal ? { signal } : undefined
      )) as {
        data: ArrayLike<number>
      }
      const data = result.data
      const target = typeof v === 'number' ? v : Number(v)
      for (let i = 0; i < data.length; i++) {
        if ((data[i] as number) === target) return i
      }
      throw new Error(
        `HealpixMode: selector value ${target} not found in coordinate '${timeDim}'. ` +
          'Use type:"index" to select by position, or provide an exact coordinate value.'
      )
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') return 0
      throw e
    }
  }

  update(_map: MapLike, gl: WebGL2RenderingContext): void {
    if (this.gl !== gl) this.gl = gl
    if (this.rawBlocks.length > 0 && this.blocks.length === 0) {
      this._buildGpu(gl)
    }
  }

  render(renderer: ZarrRenderer, context: RenderContext): void {
    if (this.blocks.length === 0) return
    const isGlobe = context.isGlobe ?? false

    const shaderProgram = renderer.getProgram(
      context.shaderData,
      context.customShaderConfig,
      !!context.mapbox,
      true,
      isGlobe
    )

    renderer.gl.useProgram(shaderProgram.program)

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
      block.region.positionSpace = isGlobe ? 'wgs84-ecef' : 'wgs84'
      renderRegion(
        context.gl,
        shaderProgram,
        block.region,
        context.worldOffsets,
        context.customShaderConfig
      )
    }
  }

  dispose(gl: WebGL2RenderingContext | WebGLRenderingContext): void {
    this._disposeBlocks(gl as WebGL2RenderingContext)
    this.rawBlocks = []
  }

  async setSelector(selector: NormalizedSelector): Promise<void> {
    this.selector = selector
    const version = ++this.selectorVersion
    const controller = new AbortController()

    this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
    try {
      await this._loadAndBuild(controller.signal)
      if (this.selectorVersion !== version) return // superseded
      if (this.gl) this._buildGpu(this.gl)
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') return
      throw e
    } finally {
      if (this.selectorVersion === version) {
        this.loadingCallback?.({
          loading: false,
          metadata: false,
          chunks: false,
        })
      }
    }
  }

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

  getQueryCapabilities(): {
    point: boolean
    timeSeries: boolean
    timeMean: boolean
  } {
    return { point: false, timeSeries: false, timeMean: false }
  }
}
