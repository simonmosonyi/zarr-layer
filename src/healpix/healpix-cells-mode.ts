/**
 * HealpixCellsMode — renders sparse regional HEALPix subsets.
 *
 * Unlike HealpixMode (which loads full contiguous blocks), this mode works
 * with stores that hold a small set of HEALPix cell centres stored as explicit
 * lat/lon coordinate arrays (e.g. DestinE ClimateDT Austria groups).
 *
 * Mesh: one diamond quad per unique cell, 2 triangles, no subdivision.
 * Vertices come from blockCornerAngNest(order, face, x0, y0, 1, u, v).
 * Texture: R32F, one texel per unique cell, square layout padded with NaN.
 * Shader path: identical to HealpixMode — reuses applyCommonUniforms +
 * renderRegion with positionSpace='wgs84-ecef' and sampleMode='linear'.
 *
 * Limitations:
 * - No antimeridian/pole cells. Clear error thrown if any vertex lon crosses ±180°
 *   or any cell centre is within 2° of a pole.
 * - Values are read in full for the point dimension on every selector change
 *   (practical for N ≤ ~10 000 cells; store-dependent chunk cost applies).
 * - fixedDataScale is accepted for consistency with other modes but should be 1
 *   for float stores (Austria stores are float64, no scale/offset needed).
 */

import type { ZarrMode, RenderContext } from '../zarr-mode'
import type { ZarrRenderer } from '../zarr-renderer'
import type {
  CRS,
  LoadingStateCallback,
  MapLike,
  NormalizedSelector,
} from '../types'
import type { XYLimits } from '../map-utils'
import type { RenderableRegion } from '../renderable-region'
import { renderRegion } from '../renderable-region'
import { normalizeLon180, encodeAbsoluteWgs84 } from '../mesh-reprojector'
import { compact, blockCornerAngNest, unwrapLonAround } from './healpix-math'
import { type PointCentresConfig, PointCentresSource } from './cell-sources'
import type { ZarrStore } from '../zarr-store'

// ---------------------------------------------------------------------------
// Config type (exposed through ZarrLayerOptions.healpixCells)
// ---------------------------------------------------------------------------

export interface HealpixCellsConfig extends PointCentresConfig {
  // PointCentresConfig already carries order, latName, lonName, group.
  // Nothing extra needed here; kept as a named alias for discoverability.
}

// ---------------------------------------------------------------------------
// GPU resource struct (one per mode, not per block)
// ---------------------------------------------------------------------------

interface CellsGpu {
  texture: WebGLTexture
  vertexBuffer: WebGLBuffer
  uvBuffer: WebGLBuffer
  indexBuffer: WebGLBuffer
  region: RenderableRegion
  texWidth: number
  texHeight: number
}

// ---------------------------------------------------------------------------
// Mesh builder
// ---------------------------------------------------------------------------

/**
 * Build positions, UVs and indices for N cells.
 * Returns raw Float64 lon/lat positions (not yet encoded).
 * Exported for unit tests only — not part of the public API.
 */
export function buildCellsMesh(
  order: number,
  ids: Uint32Array
): {
  rawPositions: Float64Array // [lon, lat] per vertex, 4 verts per cell
  uvCoords: Float32Array // [u, v] per vertex, 4 verts per cell
  indices: Uint32Array // 2 triangles per cell (CCW)
  texWidth: number
  texHeight: number
} {
  const N = ids.length
  if (N === 0) {
    return {
      rawPositions: new Float64Array(0),
      uvCoords: new Float32Array(0),
      indices: new Uint32Array(0),
      texWidth: 0,
      texHeight: 0,
    }
  }

  const texWidth = Math.ceil(Math.sqrt(N))
  const texHeight = Math.ceil(N / texWidth)

  const rawPositions = new Float64Array(N * 4 * 2)
  const uvCoords = new Float32Array(N * 4 * 2)
  const indices = new Uint32Array(N * 2 * 3)

  const nside = 1 << order
  const nsideSquared = nside * nside

  let idxPtr = 0

  for (let k = 0; k < N; k++) {
    const id = ids[k]
    const face = id >> (2 * order)
    const local = id & (nsideSquared - 1)
    const x0 = compact(local)
    const y0 = compact(local >> 1)

    // Compute cell centre lon for unwrapping reference
    const [lonCentre] = blockCornerAngNest(order, face, x0, y0, 1, 0.5, 0.5)

    // 4 corners: (u,v) in {(0,0),(1,0),(0,1),(1,1)}
    // Corner ordering: 0=(0,0), 1=(1,0), 2=(0,1), 3=(1,1)
    const cornerU = [0, 1, 0, 1]
    const cornerV = [0, 0, 1, 1]

    for (let c = 0; c < 4; c++) {
      const [lon, lat] = blockCornerAngNest(
        order,
        face,
        x0,
        y0,
        1,
        cornerU[c],
        cornerV[c]
      )

      // Validate: no antimeridian or poles
      const lonN = normalizeLon180(lon)
      if (lonN > 170 || lonN < -170) {
        throw new Error(
          `HealpixCellsMode: cell ${id} (face ${face}) has a vertex at lon=${lon.toFixed(
            2
          )}° ` +
            `which is within 10° of the antimeridian. ` +
            `Only regional (non-antimeridian-crossing) datasets are supported.`
        )
      }
      if (Math.abs(lat) > 88) {
        throw new Error(
          `HealpixCellsMode: cell ${id} has a vertex at lat=${lat.toFixed(
            2
          )}° ` + `which is within 2° of a pole. Polar cells are not supported.`
        )
      }

      // Unwrap around the cell centre to keep the quad coherent
      const lonWrapped = unwrapLonAround(lon, lonCentre)

      const vBase = k * 4 + c
      rawPositions[vBase * 2] = lonWrapped
      rawPositions[vBase * 2 + 1] = lat
    }

    // UV for this cell: centre of texel k in the row-major texture
    const tx = k % texWidth
    const ty = Math.floor(k / texWidth)
    const u = (tx + 0.5) / texWidth
    const v = (ty + 0.5) / texHeight
    for (let c = 0; c < 4; c++) {
      const vBase = k * 4 + c
      uvCoords[vBase * 2] = u
      uvCoords[vBase * 2 + 1] = v
    }

    // 2 CCW triangles: (0,2,1) and (1,2,3)
    const base = k * 4
    indices[idxPtr++] = base + 0
    indices[idxPtr++] = base + 2
    indices[idxPtr++] = base + 1
    indices[idxPtr++] = base + 1
    indices[idxPtr++] = base + 2
    indices[idxPtr++] = base + 3
  }

  return { rawPositions, uvCoords, indices, texWidth, texHeight }
}

/**
 * Build an R32F texture Float32Array of size texWidth × texHeight.
 * Cell k → texel at (k % texWidth, floor(k / texWidth)).
 * Padding texels filled with NaN.
 */
function buildCellsTexture(
  values: Float32Array,
  texWidth: number,
  texHeight: number,
  fixedDataScale: number
): Float32Array {
  const texData = new Float32Array(texWidth * texHeight).fill(NaN)
  for (let k = 0; k < values.length && k < texWidth * texHeight; k++) {
    const v = values[k]
    texData[k] = Number.isNaN(v) ? NaN : v / fixedDataScale
  }
  return texData
}

function createTexture(
  gl: WebGL2RenderingContext,
  data: Float32Array,
  width: number,
  height: number
): WebGLTexture {
  const tex = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R32F,
    width,
    height,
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
// HealpixCellsMode
// ---------------------------------------------------------------------------

export class HealpixCellsMode implements ZarrMode {
  readonly isMultiscale = false

  private source: PointCentresSource | null = null
  private gl: WebGL2RenderingContext | null = null
  private gpu: CellsGpu | null = null
  private loadingCallback: LoadingStateCallback | undefined

  // Geographic extent [minLon, minLat, maxLon, maxLat] computed from mesh corners
  private _geoBounds: [number, number, number, number] | null = null

  // CPU-side mesh built in initialize(), uploaded in update()
  private rawPositions: Float32Array | null = null
  private uvCoords: Float32Array | null = null
  private meshIndices: Uint32Array | null = null
  private texWidth = 0
  private texHeight = 0

  // CPU-side texture data (may be pending GPU upload)
  private pendingTexData: Float32Array | null = null

  // Cancellation for in-flight setSelector calls
  private selectorVersion = 0

  constructor(
    private store: ZarrStore,
    private variable: string,
    private selector: NormalizedSelector,
    private fixedDataScale: number,
    private config: HealpixCellsConfig
  ) {}

  async initialize(): Promise<void> {
    this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
    try {
      await this._loadAll()
    } finally {
      this.loadingCallback?.({ loading: false, metadata: false, chunks: false })
    }
  }

  private async _loadAll(signal?: AbortSignal): Promise<void> {
    // Create and initialize the source
    const src = new PointCentresSource(this.store, this.variable, this.config)
    await src.initialize()
    if (signal?.aborted) return

    // Build mesh (CPU)
    const { rawPositions, uvCoords, indices, texWidth, texHeight } =
      buildCellsMesh(src.order, src.ids)

    if (signal?.aborted) return

    // Compute geographic bounds from pre-encoded [lon, lat] pairs
    let minLon = Infinity,
      minLat = Infinity,
      maxLon = -Infinity,
      maxLat = -Infinity
    for (let i = 0; i < rawPositions.length; i += 2) {
      const lon = rawPositions[i],
        lat = rawPositions[i + 1]
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
    this._geoBounds = [minLon, minLat, maxLon, maxLat]

    // Encode vertex positions (absolute WGS84, no antimeridian handling)
    const encodedPositions = encodeAbsoluteWgs84(rawPositions, 0, false)

    this.rawPositions = encodedPositions
    this.uvCoords = uvCoords
    this.meshIndices = indices
    this.texWidth = texWidth
    this.texHeight = texHeight
    this.source = src

    // Load initial values
    const values = await src.readValues(this.selector)
    if (signal?.aborted) return

    this.pendingTexData = buildCellsTexture(
      values,
      texWidth,
      texHeight,
      this.fixedDataScale
    )
  }

  update(_map: MapLike, gl: WebGL2RenderingContext): void {
    if (this.gl !== gl) this.gl = gl

    if (this.rawPositions && this.meshIndices && this.pendingTexData) {
      if (!this.gpu) {
        this.gpu = this._buildGpu(gl)
      } else {
        // Texture-only update (time step changed)
        this._uploadTexData(gl, this.pendingTexData)
      }
      this.pendingTexData = null
    }
  }

  private _buildGpu(gl: WebGL2RenderingContext): CellsGpu {
    const positions = this.rawPositions!
    const uvs = this.uvCoords!
    const indices = this.meshIndices!
    const texData = this.pendingTexData!

    const texture = createTexture(gl, texData, this.texWidth, this.texHeight)

    const vertexBuffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW)

    const uvBuffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW)

    const indexBuffer = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

    const region: RenderableRegion = {
      texture,
      vertexBuffer,
      pixCoordBuffer: uvBuffer,
      indexBuffer,
      useIndexedMesh: true,
      vertexCount: indices.length,
      wgs84Bounds: { lon0: 0, lat0: 0, lon1: 1, lat1: 1 },
      mercatorBounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
      latIsAscending: true,
      positionSpace: 'wgs84-ecef',
      sampleMode: 'linear',
      width: this.texWidth,
      height: this.texHeight,
      bandData: new Map(),
      bandTextures: new Map(),
      bandTexturesUploaded: new Set(),
      bandTexturesConfigured: new Set(),
    }

    return {
      texture,
      vertexBuffer,
      uvBuffer,
      indexBuffer,
      region,
      texWidth: this.texWidth,
      texHeight: this.texHeight,
    }
  }

  private _uploadTexData(gl: WebGL2RenderingContext, data: Float32Array): void {
    if (!this.gpu) return
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.gpu.texture)
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.gpu.texWidth,
      this.gpu.texHeight,
      gl.RED,
      gl.FLOAT,
      data
    )
  }

  render(renderer: ZarrRenderer, context: RenderContext): void {
    if (!this.gpu) return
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

    this.gpu.region.positionSpace = isGlobe ? 'wgs84-ecef' : 'wgs84'
    renderRegion(
      context.gl,
      shaderProgram,
      this.gpu.region,
      context.worldOffsets,
      context.customShaderConfig
    )
  }

  async setSelector(selector: NormalizedSelector): Promise<void> {
    this.selector = selector
    if (!this.source) return

    const version = ++this.selectorVersion

    this.loadingCallback?.({ loading: true, metadata: false, chunks: true })
    try {
      const values = await this.source.readValues(selector)
      if (this.selectorVersion !== version) return

      this.pendingTexData = buildCellsTexture(
        values,
        this.texWidth,
        this.texHeight,
        this.fixedDataScale
      )

      // If GL context is already set, upload immediately via update path
      // (the layer will call update() on next frame via invalidate())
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

  dispose(gl: WebGL2RenderingContext | WebGLRenderingContext): void {
    const gl2 = gl as WebGL2RenderingContext
    if (this.gpu) {
      gl2.deleteTexture(this.gpu.texture)
      gl2.deleteBuffer(this.gpu.vertexBuffer)
      gl2.deleteBuffer(this.gpu.uvBuffer)
      gl2.deleteBuffer(this.gpu.indexBuffer)
      this.gpu = null
    }
    this.rawPositions = null
    this.uvCoords = null
    this.meshIndices = null
    this.pendingTexData = null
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
    return []
  }

  getBounds(): [number, number, number, number] | null {
    return this._geoBounds
  }

  getQueryCapabilities(): {
    point: boolean
    timeSeries: boolean
    timeMean: boolean
  } {
    return { point: false, timeSeries: false, timeMean: false }
  }

  /**
   * Report which parts of this mode would be shared with HealpixMode if merged:
   *
   * SHARED:
   *   - blockCornerAngNest() / compact() / ang2pixNest() (healpix-math.ts)
   *   - encodeAbsoluteWgs84(), normalizeLon180() (mesh-reprojector.ts)
   *   - renderRegion() + RenderableRegion interface (renderable-region.ts)
   *   - applyCommonUniforms() / getProgram() / useProgram pattern (zarr-renderer.ts)
   *   - R32F texture upload path (identical createTexture + texSubImage2D)
   *   - Selector version / cancellation pattern
   *   - LoadingStateCallback flow
   *
   * NOT SHARED (HEALPix-specific):
   *   - Block iteration over 12*4^order cells (HealpixMode)
   *   - buildHealpixTexture Morton-decode (not needed: cells are row-major here)
   *   - CellSource interface + PointCentresSource (this mode's data layer)
   *   - splitAntimeridianTriangles (skipped here; HealpixMode needs it for face 6)
   */
  _sharedPathDocs(): void {
    // Documentation only; never called at runtime.
  }
}
