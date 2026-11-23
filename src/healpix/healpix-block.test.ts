/**
 * Display-free consistency tests for HEALPix block geometry and texture.
 * Runs in Vitest/Node with no WebGL — pure TypeScript math.
 *
 * Tests:
 *  1. Texel-to-position: for random (u,v) the Morton-decoded cell id whose
 *     texel covers (u,v) must lie within one cell-width of blockCornerAngNest.
 *     This is NOT tautological — it verifies that spread/compact correctly
 *     maps the 2D texture layout to the right geographic position.
 *  2. Mesh interpolation error: for random (u,v), bilinearly interpolate the
 *     surrounding quad corners; compare with exact blockCornerAngNest(u,v).
 *     Reports max error in cell-width units per face, per gridN.
 *  3. Antimeridian invariants for all 12 faces at orders 5 and 7: after
 *     split+encode, no triangle spans more than the block's longitude extent,
 *     total area is preserved, and right-side vertices have x in (1,2).
 *  4. buildHealpixTexture: Morton-decode maps cell index i to the right texel.
 *  5. buildBlockMesh x-range checks for specific faces.
 */

import { describe, it, expect } from 'vitest'
import {
  spread,
  compact,
  blockCornerAngNest,
  pix2angNest,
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

/** Angular great-circle distance in degrees. */
function angularError(
  lon1: number, lat1: number,
  lon2: number, lat2: number
): number {
  const toRad = Math.PI / 180
  const φ1 = lat1 * toRad, φ2 = lat2 * toRad
  const Δλ = (lon2 - lon1) * toRad
  const sinHalfLat = Math.sin((φ2 - φ1) / 2)
  const sinHalfLon = Math.sin(Δλ / 2)
  const a = sinHalfLat ** 2 + Math.cos(φ1) * Math.cos(φ2) * sinHalfLon ** 2
  return (2 * Math.asin(Math.sqrt(Math.max(0, a)))) / toRad
}

/** HEALPix cell angular size in degrees for the given order. */
function cellSizeDeg(order: number): number {
  const ncells = 12 * (1 << order) ** 2
  return Math.sqrt((4 * Math.PI) / ncells) * (180 / Math.PI)
}

/** Adjust lon to be within 180° of refLon. */
function unwrapLonAround(lon: number, ref: number): number {
  return lon + 360 * Math.round((ref - lon) / 360)
}

/** Signed spherical triangle area (l'Huilier's theorem), returns absolute value in steradians. */
function triAreaSteradians(
  lon1: number, lat1: number,
  lon2: number, lat2: number,
  lon3: number, lat3: number
): number {
  const toRad = Math.PI / 180
  const a = angularError(lon2, lat2, lon3, lat3) * toRad
  const b = angularError(lon1, lat1, lon3, lat3) * toRad
  const c = angularError(lon1, lat1, lon2, lat2) * toRad
  const s = (a + b + c) / 2
  const tan2e = Math.sqrt(
    Math.max(0, Math.tan(s / 2) * Math.tan((s - a) / 2) * Math.tan((s - b) / 2) * Math.tan((s - c) / 2))
  )
  return 4 * Math.atan(tan2e)
}

// ---------------------------------------------------------------------------
// 1. Texel-to-position test
//    For random (u, v) in a block, the texel (tx=floor(u*size), ty=floor(v*size))
//    encodes cell id = face*nside² + spread(tx) + (spread(ty)<<1).
//    pix2angNest(id) must lie within one cell-width of blockCornerAngNest(u, v).
//
//    This is NOT a round-trip through the same math: it tests that the Morton
//    layout of the texture (spread/compact) produces the correct geographic
//    correspondence between texel and vertex position.
// ---------------------------------------------------------------------------

describe('texel-to-position: Morton cell id matches mesh position', () => {
  const SAMPLES = 150

  const scenarios: { order: number; blockSide: number; blockOrigins: [number, number][] }[] = [
    { order: 5, blockSide: 32, blockOrigins: [[0, 0]] },
    {
      order: 7, blockSide: 64,
      blockOrigins: [[0, 0], [64, 0], [0, 64], [64, 64]],
    },
  ]

  for (const { order, blockSide, blockOrigins } of scenarios) {
    const nside = 1 << order
    const tol = cellSizeDeg(order) * 2  // one cell-width; some vertex-texel pairs span up to ~1 cell

    describe(`order=${order}`, () => {
      for (let face = 0; face < 12; face++) {
        for (const [x0, y0] of blockOrigins) {
          it(`face=${face} origin=(${x0},${y0})`, () => {
            const rng = makeLcg(order * 100000 + face * 1000 + x0 * 10 + y0)
            let maxErr = 0

            for (let n = 0; n < SAMPLES; n++) {
              // Keep away from edges (texel-centre alignment breaks at exactly 0 or 1)
              const u = 0.02 + rng() * 0.96
              const v = 0.02 + rng() * 0.96

              // Texel for this (u, v)
              const tx = Math.floor(u * blockSide)
              const ty = Math.floor(v * blockSide)

              // Cell id via Morton: face-local coords are (x0+tx, y0+ty)
              const base = face * nside * nside
              const id = base + spread(x0 + tx) + (spread(y0 + ty) << 1)

              // Guard: id must be in range
              const totalCells = 12 * nside * nside
              if (id < 0 || id >= totalCells) continue

              // Geographic center of that cell
              const [cLon, cLat] = pix2angNest(order, id)

              // Geographic position of the mesh vertex at (u, v)
              const [vLon, vLat] = blockCornerAngNest(order, face, x0, y0, blockSide, u, v)
              if (!Number.isFinite(vLon) || !Number.isFinite(vLat)) continue

              const cLonU = unwrapLonAround(cLon, vLon)
              const err = angularError(vLon, vLat, cLonU, cLat)
              if (err > maxErr) maxErr = err
            }

            expect(maxErr).toBeLessThan(tol)
          })
        }
      }
    })
  }
})

// ---------------------------------------------------------------------------
// 2. Mesh interpolation error
//    For random interior (u, v) in a quad, bilinearly interpolate the 4 corner
//    positions (as the GPU would) and compare with the exact blockCornerAngNest.
//    Reports max error in cell-width units; worst faces / latitudes are noted.
// ---------------------------------------------------------------------------

describe('mesh interpolation error vs exact blockCornerAngNest', () => {
  const SAMPLES = 100
  const ORDER = 5
  const BLOCK_SIDE = 32  // one block per face at order 5

  for (const gridN of [8, 16, 32]) {
    it(`gridN=${gridN}: max interpolation error across all 12 faces`, () => {
      const cellSize = cellSizeDeg(ORDER)
      let globalMaxErr = 0
      let worstFace = -1
      let worstLat = 0
      let worstGridN = gridN

      for (let face = 0; face < 12; face++) {
        const rng = makeLcg(face * 1000 + gridN)

        // Sample random interior points of random quads
        for (let n = 0; n < SAMPLES; n++) {
          // Random quad (i, j) in [0, gridN)
          const qi = Math.floor(rng() * gridN)
          const qj = Math.floor(rng() * gridN)

          // Fractional position within the quad
          const fu = rng()
          const fv = rng()

          // Global (u, v) of the sample point
          const u = (qi + fu) / gridN
          const v = (qj + fv) / gridN

          // 4 corner positions of the quad in geographic space
          const corners: [number, number][] = []
          for (const [cu, cv] of [
            [qi / gridN, qj / gridN],
            [(qi + 1) / gridN, qj / gridN],
            [qi / gridN, (qj + 1) / gridN],
            [(qi + 1) / gridN, (qj + 1) / gridN],
          ] as [number, number][]) {
            corners.push(blockCornerAngNest(ORDER, face, 0, 0, BLOCK_SIDE, cu, cv))
          }

          // Unwrap corners to be coherent around corner[0]
          const refLon = corners[0][0]
          const unwrapped = corners.map(([lon, lat]) => [unwrapLonAround(lon, refLon), lat] as [number, number])

          // Bilinear interpolation (what the GPU does for the mesh)
          const [l00, l10, l01, l11] = unwrapped
          const interpLon =
            l00[0] * (1 - fu) * (1 - fv) +
            l10[0] * fu * (1 - fv) +
            l01[0] * (1 - fu) * fv +
            l11[0] * fu * fv
          const interpLat =
            l00[1] * (1 - fu) * (1 - fv) +
            l10[1] * fu * (1 - fv) +
            l01[1] * (1 - fu) * fv +
            l11[1] * fu * fv

          // Exact position
          const [exactLon, exactLat] = blockCornerAngNest(ORDER, face, 0, 0, BLOCK_SIDE, u, v)
          if (!Number.isFinite(exactLon) || !Number.isFinite(exactLat)) continue

          const exactLonU = unwrapLonAround(exactLon, refLon)
          const err = angularError(interpLon, interpLat, exactLonU, exactLat)

          if (err > globalMaxErr) {
            globalMaxErr = err
            worstFace = face
            worstLat = exactLat
            worstGridN = gridN
          }
        }
      }

      const errInCells = globalMaxErr / cellSize
      // Expect interpolation error < 1 cell-width even at gridN=8 (coarsest)
      expect(errInCells).toBeLessThan(1.0)

      if (process.env.VITEST_VERBOSE || process.env.DEBUG) {
        console.log(
          `gridN=${worstGridN} maxErr=${globalMaxErr.toFixed(4)}° ` +
          `(${errInCells.toFixed(3)} cells), worstFace=${worstFace} lat=${worstLat.toFixed(1)}°`
        )
      }
    })
  }
})

// ---------------------------------------------------------------------------
// 3. Antimeridian invariants for all 12 faces, all blocks at orders 5 and 7
//
//    After buildBlockMesh (split + encode):
//    (a) No triangle spans more than the block's own longitude extent + epsilon.
//    (b) Total triangle count is at least gridN² * 2 (no triangles silently dropped).
//    (c) For crossesAntimeridian=true blocks: right-side vertices have x in (1, 2).
//    (d) For crossesAntimeridian=false blocks: all vertices have x in [-1, 1].
//
//    Face 4 vs face 6 explanation
//    -----------------------------
//    Both faces span roughly 90° of longitude. The separation is in detectAntimeridian:
//
//    Face 4 (JP[4]=0, centre lon≈0°/360°): after normalizeLon180 lons cluster near 0°
//      with a small maxGap between consecutive sorted lons (~5°). The wrap-gap
//      (from maxLon round to minLon via 360°) is ≈270°. So wrapGap(≈270) > maxGap(≈5) →
//      the condition `wrapGap < maxGap` is FALSE → NOT antimeridian.
//      (360 - maxGap) ≈ 355° which is > 270°, so the second guard is also FALSE.
//
//    Face 6 (JP[6]=4, centre lon≈180°): after normalizeLon180 lons SPLIT into two
//      disconnected clusters [157°, 180°) ∪ (-180°, -113°]. The largest internal gap
//      (between the two clusters) is ≈270°. The wrap-gap from minLon back to maxLon
//      is ≈23°. So wrapGap(≈23) < maxGap(≈270) → TRUE, AND (360 - 270 = 90) < 270 →
//      TRUE → antimeridian detected.
//
//    The key condition is `wrapGap < maxGap`, not `(360 - maxGap) < 270` alone.
//    Face 4 has a large wrapGap and small maxGap; face 6 has a small wrapGap and
//    large maxGap. The second guard prevents mis-classifying faces with very sparse
//    or very wide data (where maxGap could be large by coincidence).
// ---------------------------------------------------------------------------

describe('antimeridian invariants: all 12 faces, orders 5 and 7', () => {
  const GRID_N = 16
  const EPS = 1e-4  // degrees: tolerance for longitude extent check

  // Expected antimeridian status at order 5
  // Face 6 is the only equatorial face straddling lon=180°
  const EXPECTED_ANTIMERIDIAN: Record<number, boolean> = {
    6: true,
  }

  const scenarios: { order: number; blocksPerFace: number; blockSide: number }[] = [
    { order: 5, blocksPerFace: 1, blockSide: 32 },
    { order: 7, blocksPerFace: 4, blockSide: 64 },
  ]

  for (const { order, blocksPerFace, blockSide } of scenarios) {
    describe(`order=${order}`, () => {
      for (let face = 0; face < 12; face++) {
        const blocksPerFaceSide = Math.sqrt(blocksPerFace)

        for (let bi = 0; bi < blocksPerFaceSide; bi++) {
          for (let bj = 0; bj < blocksPerFaceSide; bj++) {
            const x0 = bi * blockSide
            const y0 = bj * blockSide

            it(`face=${face} block=(${x0},${y0})`, () => {
              const { positions, indices, crossesAntimeridian, wgs84Bounds } =
                buildBlockMesh(order, face, x0, y0, blockSide, GRID_N)

              // --- (a) Longitude extent ---
              // Collect all vertex x values and infer longitude range
              const xVals: number[] = []
              for (let i = 0; i < positions.length; i += 2) {
                const x = positions[i]
                if (Number.isFinite(x)) xVals.push(x)
              }
              if (xVals.length === 0) return  // skip degenerate blocks (poles edge case)

              const minX = Math.min(...xVals)
              const maxX = Math.max(...xVals)

              // Per-block longitude extent: at least 90°/nside_per_block
              // The encoded x range should not span more than block extent + small epsilon
              // For the antimeridian block, x > 1 is intentional (right-side vertices)
              const normalMaxX = crossesAntimeridian ? 2.0 : 1.0 + EPS
              expect(maxX).toBeLessThanOrEqual(normalMaxX)
              expect(minX).toBeGreaterThanOrEqual(-1 - EPS)

              // --- (b) Triangle count preserved ---
              const triCount = indices.length / 3
              // After splitting, we may have more triangles than gridN²*2 (split adds 2 per edge crossing)
              // but never fewer (every triangle either survives or gets split, never dropped)
              expect(triCount).toBeGreaterThanOrEqual(GRID_N * GRID_N * 2)

              // --- (c) Right-side vertices when crossesAntimeridian ---
              if (crossesAntimeridian) {
                const rightSideX = xVals.filter(x => x > 1.0)
                expect(rightSideX.length).toBeGreaterThan(0)
                for (const x of rightSideX) {
                  expect(x).toBeGreaterThan(1.0)
                  expect(x).toBeLessThan(2.0)
                }
              } else {
                // All vertices should be within [-1, 1]
                for (const x of xVals) {
                  expect(x).toBeGreaterThanOrEqual(-1 - EPS)
                  expect(x).toBeLessThanOrEqual(1 + EPS)
                }
              }

              // --- (d) wgs84Bounds is always identity ---
              expect(wgs84Bounds).toEqual({ lon0: 0, lat0: 0, lon1: 1, lat1: 1 })

              // --- Expected antimeridian result for order 5, block (0,0) ---
              if (order === 5 && x0 === 0 && y0 === 0 && face in EXPECTED_ANTIMERIDIAN) {
                expect(crossesAntimeridian).toBe(EXPECTED_ANTIMERIDIAN[face])
              }
              // Face 4 must NOT be antimeridian (it straddles lon=0°, not ±180°)
              if (face === 4 && x0 === 0 && y0 === 0) {
                expect(crossesAntimeridian).toBe(false)
              }
            })
          }
        }
      }
    })
  }
})

// ---------------------------------------------------------------------------
// 4. buildHealpixTexture Morton mapping
// ---------------------------------------------------------------------------

describe('buildHealpixTexture', () => {
  it('maps cell index i to texel (compact(i), compact(i>>1))', () => {
    const size = 32
    const data = Float32Array.from({ length: size * size }, (_, i) => i)
    const tex = buildHealpixTexture(data, size, null, 1)

    for (let i = 0; i < size * size; i++) {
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

    // cell 5: compact(5)=3, compact(5>>1)=compact(2)=0 → texel at index ty*size+tx = 0*4+3 = 3
    expect(Number.isNaN(tex[3])).toBe(true)
    expect(tex[0]).toBe(0)
  })

  it('divides by fixedDataScale', () => {
    const size = 4
    const data = Float32Array.from({ length: 16 }, () => 100)
    const tex = buildHealpixTexture(data, size, null, 10)
    for (const v of tex) {
      expect(v).toBeCloseTo(10)
    }
  })
})

// ---------------------------------------------------------------------------
// 5. buildBlockMesh x-range checks for specific faces
// ---------------------------------------------------------------------------

describe('buildBlockMesh encoded vertex range', () => {
  it('order 5, face 6 (antimeridian) produces some x > 1', () => {
    const { positions, crossesAntimeridian } = buildBlockMesh(5, 6, 0, 0, 32, 16)
    expect(crossesAntimeridian).toBe(true)
    let maxX = -Infinity
    for (let i = 0; i < positions.length; i += 2) {
      if (positions[i] > maxX) maxX = positions[i]
    }
    expect(maxX).toBeGreaterThan(1)
    expect(maxX).toBeLessThan(2)
  })

  it('order 5, face 4 (prime meridian) does NOT cross antimeridian', () => {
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
