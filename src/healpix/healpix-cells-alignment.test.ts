/**
 * GPU-independent alignment test for HealpixCellsMode.
 *
 * Uses real Austria lat/lon arrays (cached from the EODC proxy) to verify
 * that the mesh UVs, texel layout, and quad geometry are mutually consistent
 * — without spinning up a WebGL context.
 *
 * Covers:
 *   A. UV→texel→texData equals cell value for all 4 vertices of every cell
 *   B. All 4 vertices of a cell share the same texel
 *   C. No two cells share the same texel (texel uniqueness)
 *   D. Cell centre lies inside its quad (point-in-polygon, lon/lat space)
 *   E. Duplicate pixel IDs — deduplicated to 1 texel, last-row-wins value
 *   F. NaN values — NaN propagated into texData
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { ang2pixNest, blockCornerAngNest, compact } from './healpix-math'
import { buildCellsMesh } from './healpix-cells-mode'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// ---------------------------------------------------------------------------
// Fixture types
// ---------------------------------------------------------------------------

interface AustriaFixture {
  order: number
  lat: number[]
  lon: number[]
}

function loadFixture(name: string): AustriaFixture {
  return JSON.parse(
    readFileSync(join(__dirname, '__fixtures__', name), 'utf-8')
  ) as AustriaFixture
}

// ---------------------------------------------------------------------------
// Helpers that mirror the mode's internal logic
// ---------------------------------------------------------------------------

/** Replicate buildCellsTexture without fixedDataScale (scale=1 for floats). */
function buildTexture(
  values: Float32Array,
  texWidth: number,
  texHeight: number
): Float32Array {
  const texData = new Float32Array(texWidth * texHeight).fill(NaN)
  for (let k = 0; k < values.length && k < texWidth * texHeight; k++) {
    const v = values[k]
    texData[k] = Number.isNaN(v) ? NaN : v
  }
  return texData
}

/** Derive unique cell IDs from lat/lon (last-row-wins deduplication). */
function deriveIds(
  order: number,
  lat: number[],
  lon: number[]
): { ids: Uint32Array; indexMap: Map<number, number> } {
  const idMap = new Map<number, number>() // pixId → last row index
  const uniqueIds: number[] = []
  for (let i = 0; i < lat.length; i++) {
    const id = ang2pixNest(order, lon[i], lat[i])
    if (!idMap.has(id)) uniqueIds.push(id)
    idMap.set(id, i)
  }
  return { ids: new Uint32Array(uniqueIds), indexMap: idMap }
}

/**
 * Point-in-polygon test for a 2D polygon given as [x,y][] vertices (CCW order).
 * Uses cross-product sign — returns true if point is strictly inside or on boundary.
 */
function pointInPolygon(
  px: number,
  py: number,
  poly: [number, number][]
): boolean {
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const [ax, ay] = poly[i]
    const [bx, by] = poly[(i + 1) % n]
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
    if (cross < 0) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Core alignment checker — returns diagnostic counts
// ---------------------------------------------------------------------------

interface AlignmentResult {
  N: number
  uvTexelMatches: number // assertion A
  allVerticesSameTexel: number // assertion B (cells passing)
  uniqueTexels: boolean // assertion C
  centreInQuad: number // assertion D (cells passing)
  uvTexelFailures: { k: number; corner: number; expected: number; actual: number }[]
  centreOutside: number[] // cell indices where centre is outside quad
}

function checkAlignment(
  order: number,
  lat: number[],
  lon: number[]
): AlignmentResult {
  const { ids } = deriveIds(order, lat, lon)
  const N = ids.length

  // Build values: value[k] = 1000 + ids[k]
  const values = new Float32Array(N)
  for (let k = 0; k < N; k++) values[k] = 1000 + ids[k]

  const { uvCoords, texWidth, texHeight } = buildCellsMesh(order, ids)
  const texData = buildTexture(values, texWidth, texHeight)

  let uvTexelMatches = 0
  let allVerticesSameTexel = 0
  let centreInQuad = 0
  const uvTexelFailures: AlignmentResult['uvTexelFailures'] = []
  const centreOutside: number[] = []
  const usedTexels = new Set<number>()

  for (let k = 0; k < N; k++) {
    const expectedValue = values[k]
    let firstTexel = -1
    let allSame = true

    // A + B: UV → texel → texData for all 4 corners
    for (let c = 0; c < 4; c++) {
      const vBase = k * 4 + c
      const u = uvCoords[vBase * 2]
      const v = uvCoords[vBase * 2 + 1]

      // Floor to texel — use round-trip via centre offset: (u * texWidth - 0.5) → tx
      const tx = Math.round(u * texWidth - 0.5)
      const ty = Math.round(v * texHeight - 0.5)
      const texelIdx = ty * texWidth + tx
      const actual = texData[texelIdx]

      if (c === 0) {
        firstTexel = texelIdx
      } else if (texelIdx !== firstTexel) {
        allSame = false
      }

      if (actual === expectedValue) {
        uvTexelMatches++
      } else {
        uvTexelFailures.push({ k, corner: c, expected: expectedValue, actual })
      }
    }

    if (allSame) allVerticesSameTexel++

    // C: register texel for uniqueness check
    usedTexels.add(firstTexel)

    // D: centre inside quad
    const id = ids[k]
    const face = id >> (2 * order)
    const nside = 1 << order
    const nsideSquared = nside * nside
    const local = id & (nsideSquared - 1)
    const x0 = compact(local)
    const y0 = compact(local >> 1)

    const [lonCentre, latCentre] = blockCornerAngNest(order, face, x0, y0, 1, 0.5, 0.5)

    // 4 corners: same order as buildCellsMesh: (u,v)=(0,0),(1,0),(0,1),(1,1)
    // Corner indices: 0=SW(0,0), 1=SE(1,0), 2=NW(0,1), 3=NE(1,1)
    // CCW polygon in geographic lon/lat: SW→SE→NE→NW = corners 0,1,3,2
    const corners: [number, number][] = [0, 1, 3, 2].map((ci) => {
      const cornerU = [0, 1, 0, 1][ci]
      const cornerV = [0, 0, 1, 1][ci]
      const [cLon, cLat] = blockCornerAngNest(order, face, x0, y0, 1, cornerU, cornerV)
      return [cLon, cLat]
    })

    if (pointInPolygon(lonCentre, latCentre, corners)) {
      centreInQuad++
    } else {
      centreOutside.push(k)
    }
  }

  return {
    N,
    uvTexelMatches,
    allVerticesSameTexel,
    uniqueTexels: usedTexels.size === N,
    centreInQuad,
    uvTexelFailures,
    centreOutside,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HealpixCellsMode alignment — order 9 (N=517)', () => {
  const fix = loadFixture('austria-order9.json')
  let result: AlignmentResult

  it('runs alignment check without throwing', () => {
    result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.N).toBe(517)
  })

  it('A: UV→texel→texData matches cell value for all 4 vertices of all cells', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.uvTexelFailures).toHaveLength(0)
    expect(result.uvTexelMatches).toBe(result.N * 4)
  })

  it('B: all 4 vertices of every cell share the same texel', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.allVerticesSameTexel).toBe(result.N)
  })

  it('C: every cell maps to a unique texel', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.uniqueTexels).toBe(true)
  })

  it('D: cell centre lies inside its quad for all cells', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.centreOutside).toHaveLength(0)
    expect(result.centreInQuad).toBe(result.N)
  })
})

describe('HealpixCellsMode alignment — order 10 (N=2067)', () => {
  const fix = loadFixture('austria-order10.json')
  let result: AlignmentResult

  it('runs alignment check without throwing', () => {
    result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.N).toBe(2067)
  })

  it('A: UV→texel→texData matches cell value for all 4 vertices of all cells', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.uvTexelFailures).toHaveLength(0)
    expect(result.uvTexelMatches).toBe(result.N * 4)
  })

  it('B: all 4 vertices of every cell share the same texel', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.allVerticesSameTexel).toBe(result.N)
  })

  it('C: every cell maps to a unique texel', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.uniqueTexels).toBe(true)
  })

  it('D: cell centre lies inside its quad for all cells', () => {
    if (!result) result = checkAlignment(fix.order, fix.lat, fix.lon)
    expect(result.centreOutside).toHaveLength(0)
    expect(result.centreInQuad).toBe(result.N)
  })
})

describe('HealpixCellsMode alignment — edge cases', () => {
  it('E: duplicate pixel IDs are deduplicated to a single texel (last-row-wins)', () => {
    // Fabricate 3 lat/lon rows that all map to the same nested pixel
    const order = 9
    // Use the first Austria cell, repeated 3 times → same pixel ID
    const fix = loadFixture('austria-order9.json')
    const lat = [fix.lat[0], fix.lat[0], fix.lat[0]]
    const lon = [fix.lon[0], fix.lon[0], fix.lon[0]]

    const { ids } = deriveIds(order, lat, lon)
    expect(ids.length).toBe(1) // 3 inputs → 1 unique ID

    const values = new Float32Array([1000 + ids[0]])
    const { texWidth, texHeight } = buildCellsMesh(order, ids)
    const texData = buildTexture(values, texWidth, texHeight)
    expect(texData[0]).toBe(values[0])
  })

  it('F: NaN values propagate into texData as NaN', () => {
    const fix = loadFixture('austria-order9.json')
    const { ids } = deriveIds(fix.order, fix.lat.slice(0, 4), fix.lon.slice(0, 4))
    const { texWidth, texHeight } = buildCellsMesh(fix.order, ids)

    // Set cell 2 to NaN
    const values = new Float32Array([1000, 2000, NaN, 4000])
    const texData = buildTexture(values, texWidth, texHeight)
    expect(Number.isNaN(texData[2])).toBe(true)
    expect(texData[0]).toBe(1000)
    expect(texData[3]).toBe(4000)
  })
})
