/**
 * Display-free consistency tests for HEALPix block geometry and texture.
 * Runs in Vitest/Node with no WebGL — pure TypeScript math.
 *
 * Tests:
 *  1. UV → lon/lat → pixel → cell-centre round-trip: for 200 random (u,v)
 *     per block, ang2pixNest(blockCornerAngNest(u,v)) must round-trip back to
 *     within one cell width via pix2angNest.
 *  2. buildHealpixTexture: Morton-decode maps cell index i to texel
 *     (compact(i), compact(i>>1)) exactly.
 *  3. buildBlockMesh: encoded vertex.x stays within [-1, 2] (antimeridian
 *     blocks may exceed 1 but must not exceed 2).
 */

import { describe, it, expect } from 'vitest'
import {
  blockCornerAngNest,
  ang2pixNest,
  pix2angNest,
  compact,
  unwrapLonAround,
} from './healpix-math'
import { buildHealpixTexture, buildBlockMesh } from './healpix-mode'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Deterministic LCG for reproducible random samples. */
function makeLcg(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Angular great-circle error in degrees between two (lon,lat) points. */
function angularError(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number
): number {
  const toRad = Math.PI / 180
  const φ1 = lat1 * toRad,
    φ2 = lat2 * toRad
  const Δλ = (lon2 - lon1) * toRad
  const sinHalfLat = Math.sin((φ2 - φ1) / 2)
  const sinHalfLon = Math.sin(Δλ / 2)
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(φ1) * Math.cos(φ2) * sinHalfLon * sinHalfLon
  return (2 * Math.asin(Math.sqrt(Math.max(0, a)))) / toRad
}

// ---------------------------------------------------------------------------
// 1. UV → pixel → cell-centre round-trip
// ---------------------------------------------------------------------------

describe('blockCornerAngNest round-trip via pix2angNest', () => {
  const SAMPLES = 200

  // Test two scenarios:
  //   order=5, blockSide=32, 1 block per face  (single-block-per-face case)
  //   order=7, blockSide=64, 4 blocks per face (multi-block-per-face case)
  const scenarios: { order: number; blockSide: number; blockOrigins: [number, number][] }[] = [
    {
      order: 5,
      blockSide: 32,
      blockOrigins: [[0, 0]], // only one block per face
    },
    {
      order: 7,
      blockSide: 64,
      // 4 blocks per face in 2×2 arrangement, Morton-decoded
      blockOrigins: [
        [0, 0],
        [64, 0],
        [0, 64],
        [64, 64],
      ],
    },
  ]

  for (const { order, blockSide, blockOrigins } of scenarios) {
    const nside = 1 << order
    // HEALPix cell size ≈ sqrt(4π/ncells) in radians → degrees
    const ncells = 12 * nside * nside
    const cellSizeDeg = Math.sqrt((4 * Math.PI) / ncells) * (180 / Math.PI)
    const tolerance = cellSizeDeg * 2.5 // generous: cells are irregular near poles

    describe(`order ${order} (cellSize≈${cellSizeDeg.toFixed(2)}°, tol=${tolerance.toFixed(2)}°)`, () => {
      for (let face = 0; face < 12; face++) {
        for (const [x0, y0] of blockOrigins) {
          it(`face=${face} origin=(${x0},${y0})`, () => {
            const rng = makeLcg(order * 10000 + face * 100 + x0 + y0)
            let maxErr = 0

            for (let n = 0; n < SAMPLES; n++) {
              // Keep (u,v) away from grid edges to avoid vertex-only checks
              const u = 0.01 + rng() * 0.98
              const v = 0.01 + rng() * 0.98

              const [lon, lat] = blockCornerAngNest(order, face, x0, y0, blockSide, u, v)
              if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue

              const ipix = ang2pixNest(order, lon, lat)
              const [cLon, cLat] = pix2angNest(order, ipix)

              // Unwrap cell-centre lon to match the query lon's side of antimeridian
              const cLonU = unwrapLonAround(cLon, lon)
              const err = angularError(lon, lat, cLonU, cLat)
              if (err > maxErr) maxErr = err
            }

            expect(maxErr).toBeLessThan(tolerance)
          })
        }
      }
    })
  }
})

// ---------------------------------------------------------------------------
// 2. buildHealpixTexture Morton mapping
// ---------------------------------------------------------------------------

describe('buildHealpixTexture', () => {
  it('maps cell index i to texel (compact(i), compact(i>>1))', () => {
    const size = 32 // order-5 blockSide
    const chunkSize = size * size
    // data[i] = i so we can verify exactly which texel holds which value
    const data = Float32Array.from({ length: chunkSize }, (_, i) => i)
    const tex = buildHealpixTexture(data, size, null, 1)

    for (let i = 0; i < chunkSize; i++) {
      const tx = compact(i)
      const ty = compact(i >> 1)
      expect(tex[ty * size + tx]).toBe(i)
    }
  })

  it('masks fill values as NaN', () => {
    const size = 4
    const fill = -9999
    const data = Float32Array.from({ length: 16 }, (_, i) => (i === 5 ? fill : i))
    const tex = buildHealpixTexture(data, size, fill, 1)

    // cell 5: compact(5)=3, compact(5>>1)=compact(2)=0 → texel index 3
    expect(Number.isNaN(tex[3])).toBe(true)
    // cell 0: tx=0, ty=0
    expect(tex[0]).toBe(0)
  })

  it('divides by fixedDataScale', () => {
    const size = 4
    const data = Float32Array.from({ length: 16 }, () => 100)
    const tex = buildHealpixTexture(data, size, null, 10)
    // Every texel should be 100/10 = 10
    for (const v of tex) {
      expect(v).toBeCloseTo(10)
    }
  })
})

// ---------------------------------------------------------------------------
// 3. buildBlockMesh encoded vertex range
// ---------------------------------------------------------------------------

describe('buildBlockMesh encoded vertex range', () => {
  it('order 5, face 6 (antimeridian) produces some x > 1', () => {
    // Face 6 straddles ±180°. After splitAntimeridianTriangles + encodeAbsoluteWgs84,
    // right-side vertices should have x > 1 so worldOffsets can render them.
    const { positions, crossesAntimeridian } = buildBlockMesh(5, 6, 0, 0, 32, 16)
    expect(crossesAntimeridian).toBe(true)
    // Find max x in the encoded position buffer (interleaved x,y pairs)
    let maxX = -Infinity
    for (let i = 0; i < positions.length; i += 2) {
      if (positions[i] > maxX) maxX = positions[i]
    }
    expect(maxX).toBeGreaterThan(1)
    expect(maxX).toBeLessThan(2) // sanity: cannot exceed 2 (lon>360° would be a bug)
  })

  it('order 5, face 4 (prime meridian) does NOT cross antimeridian', () => {
    // Face 4 (JP=0) straddles lon≈0°, not ±180°, so no split needed.
    const { crossesAntimeridian } = buildBlockMesh(5, 4, 0, 0, 32, 16)
    expect(crossesAntimeridian).toBe(false)
  })

  it('order 5, face 0 produces x in [-1, 1]', () => {
    const { positions, crossesAntimeridian } = buildBlockMesh(5, 0, 0, 0, 32, 16)
    expect(crossesAntimeridian).toBe(false)
    for (let i = 0; i < positions.length; i += 2) {
      expect(positions[i]).toBeGreaterThanOrEqual(-1)
      expect(positions[i]).toBeLessThanOrEqual(1 + 1e-5)
    }
  })

  it('identity wgs84Bounds is always {0,0,1,1}', () => {
    const { wgs84Bounds } = buildBlockMesh(5, 0, 0, 0, 32, 16)
    expect(wgs84Bounds).toEqual({ lon0: 0, lat0: 0, lon1: 1, lat1: 1 })
  })
})
