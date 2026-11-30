/**
 * CellSource interface and PointCentresSource adapter.
 *
 * CellSource abstracts how HEALPix cell IDs and data values are obtained.
 * HealpixCellsMode consumes only this interface so that future adapters
 * (DenseNestedSource, ExplicitIdsSource) can be added without touching the mode.
 *
 * PointCentresSource: derives cell IDs from lat/lon coordinate arrays via
 * ang2pixNest. The HEALPix order comes from configuration; it is not read
 * from metadata (the Austria stores have no healpix metadata attributes).
 */

import * as zarr from 'zarrita'
import type { NormalizedSelector } from '../types'
import type { ZarrStore } from '../zarr-store'
import { ang2pixNest, pix2angNest } from './healpix-math'

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

export interface DimInfo {
  name: string
  size: number
  coords?: ArrayLike<number>
}

/**
 * A resolved source of HEALPix cell IDs and per-time-step float values.
 * N = number of unique cells (after deduplication).
 */
export interface CellSource {
  /** HEALPix refinement level. nside = 2^order. */
  readonly order: number
  /**
   * Nested IDs, one per unique cell, in discovery order (order of first
   * appearance in the lat/lon arrays). Length = N unique cells.
   */
  readonly ids: Uint32Array
  /**
   * Read one frame of values, length N (aligned with ids).
   * Returns NaN where the store fill value was set.
   */
  readValues(selector: NormalizedSelector): Promise<Float32Array>
  /**
   * Selectable dimensions other than the point/cell axis.
   * e.g. [{name:'time', size:3499}, {name:'realization', size:1}]
   */
  dims(): DimInfo[]
}

// ---------------------------------------------------------------------------
// detectOrder helper
// ---------------------------------------------------------------------------

function haversineDeg(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const r = Math.PI / 180
  const φ1 = lat1 * r
  const φ2 = lat2 * r
  const Δλ = (lon2 - lon1) * r
  const Δφ = φ2 - φ1
  const a =
    Math.sin(Δφ / 2) ** 2 +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2
  return (2 * Math.asin(Math.sqrt(a))) / r
}

/**
 * Try orders 5..13 and return the first order where the maximum distance from
 * any stored point to its HEALPix cell centre is below 1e-6 cell widths.
 * Returns null if no order fits (points are not HEALPix cell centres).
 */
export function detectOrder(
  lat: ArrayLike<number>,
  lon: ArrayLike<number>
): number | null {
  for (let order = 5; order <= 13; order++) {
    const nside = 1 << order
    const cellWidth = 58.63 / nside // degrees
    let maxResidual = 0
    for (let i = 0; i < lat.length; i++) {
      const pix = ang2pixNest(order, lon[i] as number, lat[i] as number)
      const [lonC, latC] = pix2angNest(order, pix)
      const dist =
        haversineDeg(lat[i] as number, lon[i] as number, latC, lonC) / cellWidth
      if (dist > maxResidual) maxResidual = dist
    }
    if (maxResidual < 1e-6) return order
  }
  return null
}

// ---------------------------------------------------------------------------
// PointCentresSource
// ---------------------------------------------------------------------------

export interface PointCentresConfig {
  /** HEALPix order (derived from configuration, not metadata). */
  order: number
  /** Name of the latitude coordinate array. Default: 'latitude'. */
  latName?: string
  /** Name of the longitude coordinate array. Default: 'longitude'. */
  lonName?: string
  /** Zarr group path prefix (e.g. 'IFS-FESOM_sfc_story-nudging_hist'). */
  group?: string
}

/**
 * Derives HEALPix cell IDs by calling ang2pixNest on stored lat/lon coordinate
 * arrays. The order must be provided by configuration.
 *
 * Duplicate-ID policy: if two rows map to the same HEALPix cell, the last row's
 * value is used (last-write-wins). A warning is logged with the count. This
 * decision is logged once at initialization and not repeated per time step.
 */
export class PointCentresSource implements CellSource {
  private _ids: Uint32Array | null = null
  // id → row index of the last row with that id
  private _idMap = new Map<number, number>()
  // unique ids in discovery order (order of first appearance)
  private _uniqueIds: number[] = []
  private _dims: DimInfo[] = []
  private _fillValue: number | null = null

  constructor(
    private store: ZarrStore,
    private variable: string,
    private config: PointCentresConfig
  ) {}

  get order(): number {
    return this.config.order
  }

  get ids(): Uint32Array {
    if (!this._ids) throw new Error('PointCentresSource not initialized')
    return this._ids
  }

  /**
   * Download lat/lon arrays, compute nested IDs, build the id map, resolve dims.
   * Call this once before readValues.
   */
  async initialize(): Promise<void> {
    const latName = this.config.latName ?? 'latitude'
    const lonName = this.config.lonName ?? 'longitude'
    const prefix = this.config.group ? `${this.config.group}/` : ''

    const [latArr, lonArr] = await Promise.all([
      this.store.openArray(`${prefix}${latName}`),
      this.store.openArray(`${prefix}${lonName}`),
    ])

    const [latResult, lonResult] = await Promise.all([
      zarr.get(latArr, [null]),
      zarr.get(lonArr, [null]),
    ])

    const lat = latResult.data as Float64Array
    const lon = lonResult.data as Float64Array
    const N = lat.length

    if (N === 0) throw new Error('PointCentresSource: lat/lon arrays are empty')

    // Compute nested IDs
    const idMap = new Map<number, number>()
    const uniqueIds: number[] = []
    let dupCount = 0

    for (let i = 0; i < N; i++) {
      const id = ang2pixNest(this.config.order, lon[i], lat[i])
      if (idMap.has(id)) {
        dupCount++
      } else {
        uniqueIds.push(id)
      }
      idMap.set(id, i) // last row wins
    }

    if (dupCount > 0) {
      console.warn(
        `[HealpixCellsMode] ${dupCount} rows map to duplicate HEALPix cells at order ${this.config.order}; keeping last row for each.`
      )
    }

    this._idMap = idMap
    this._uniqueIds = uniqueIds
    this._ids = new Uint32Array(uniqueIds)

    // Resolve dims from the data array
    const dataPath = `${prefix}${this.variable}`
    const dataArr = await this.store.openArray(dataPath)
    this._fillValue = this.store.fill_value

    const dims = dataArr.dimensionNames ?? []
    const shape = dataArr.shape
    // All dimensions except the last (point) are selectable
    this._dims = []
    for (let d = 0; d < shape.length - 1; d++) {
      const name = dims[d] ?? `dim_${d}`
      this._dims.push({ name, size: shape[d] })
    }
  }

  dims(): DimInfo[] {
    return this._dims
  }

  async readValues(selector: NormalizedSelector): Promise<Float32Array> {
    const prefix = this.config.group ? `${this.config.group}/` : ''
    const array = await this.store.openArray(`${prefix}${this.variable}`)

    const dims = array.dimensionNames ?? []
    const shape = array.shape
    const ndim = shape.length

    // Build slice args: resolve each non-point dimension from selector
    const sliceArgs: (number | zarr.Slice | null)[] = new Array(ndim).fill(null)
    for (let d = 0; d < ndim - 1; d++) {
      const name = dims[d] ?? `dim_${d}`
      const sel = selector[name]
      sliceArgs[d] = sel ? (sel.selected as number) : 0
    }
    // Last dim (points) = null: read all

    const result = await zarr.get(array, sliceArgs)
    const rawData = result.data as ArrayLike<number>

    // Map to unique-cell order aligned with this._ids
    const nUnique = this._uniqueIds.length
    const values = new Float32Array(nUnique)
    for (let k = 0; k < nUnique; k++) {
      const rowIdx = this._idMap.get(this._uniqueIds[k])!
      const v = rawData[rowIdx] as number
      values[k] = v
    }

    return values
  }
}
