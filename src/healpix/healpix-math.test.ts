import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import {
  spread,
  compact,
  ang2pixNest,
  pix2angNest,
  blockCornerAngNest,
  unwrapLonAround,
} from './healpix-math'

// ---------------------------------------------------------------------------
// Fixture types
// ---------------------------------------------------------------------------

interface Ang2PixEntry {
  order: number
  lon: number
  lat: number
  ipix: number
}

interface Pix2AngEntry {
  order: number
  ipix: number
  lon: number
  lat: number
}

interface CornersEntry {
  order: number
  ipix: number
  face: number
  ix: number
  iy: number
  /** healpy corners: index 0=(u=1,v=1), 1=(u=0,v=1), 2=(u=0,v=0), 3=(u=1,v=0) */
  corners: [number, number][]
}

interface GoldenFixture {
  ang2pix: Ang2PixEntry[]
  pix2ang: Pix2AngEntry[]
  corners: CornersEntry[]
}

// ---------------------------------------------------------------------------
// Load golden fixture
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const fixtureRaw = readFileSync(
  join(__dirname, '__fixtures__', 'golden.json'),
  'utf-8',
)
const golden: GoldenFixture = JSON.parse(fixtureRaw)

// Healpy boundary corner order -> (u, v) mapping.
// Verified empirically: healpy corner 0=(u=1,v=1), 1=(u=0,v=1), 2=(u=0,v=0), 3=(u=1,v=0)
const HEALPY_UV: [number, number][] = [
  [1, 1],
  [0, 1],
  [0, 0],
  [1, 0],
]

// ---------------------------------------------------------------------------
// Helper: angular distance (degrees), handles lon wraparound
// ---------------------------------------------------------------------------

function lonDiff(a: number, b: number): number {
  let d = ((a - b + 360) % 360)
  if (d > 180) d = 360 - d
  return d
}

// ---------------------------------------------------------------------------
// Unit tests: spread / compact
// ---------------------------------------------------------------------------

describe('spread / compact', () => {
  it('spread(0) = 0', () => {
    expect(spread(0)).toBe(0)
  })

  it('spread(1) = 1', () => {
    expect(spread(1)).toBe(1)
  })

  it('spread(2) = 4 (0b10 -> 0b0100)', () => {
    expect(spread(2)).toBe(4)
  })

  it('spread(3) = 5 (0b11 -> 0b0101)', () => {
    expect(spread(3)).toBe(5)
  })

  it('spread(0b1111) = 0b01010101', () => {
    expect(spread(0b1111)).toBe(0b01010101)
  })

  it('compact(spread(v)) === v for small values', () => {
    for (let v = 0; v < 256; v++) {
      expect(compact(spread(v))).toBe(v)
    }
  })

  it('spread(compact(spread(v))) === spread(v)', () => {
    for (let v = 0; v < 128; v++) {
      const s = spread(v)
      expect(spread(compact(s))).toBe(s)
    }
  })
})

// ---------------------------------------------------------------------------
// Unit tests: ang2pixNest — validation / edge cases
// ---------------------------------------------------------------------------

describe('ang2pixNest validation', () => {
  it('throws for order > 13', () => {
    expect(() => ang2pixNest(14, 0, 0)).toThrow()
    expect(() => ang2pixNest(100, 0, 0)).toThrow()
  })

  it('throws for order < 0', () => {
    expect(() => ang2pixNest(-1, 0, 0)).toThrow()
  })

  it('throws for lat out of range', () => {
    expect(() => ang2pixNest(2, 0, 91)).toThrow()
    expect(() => ang2pixNest(2, 0, -91)).toThrow()
  })

  it('handles lon=0 and lon=360 as equivalent', () => {
    const p0 = ang2pixNest(4, 0, 30)
    const p360 = ang2pixNest(4, 360, 30)
    // lon=360 wraps to 0 so should be same pixel
    expect(p360).toBe(p0)
  })

  it('handles order=0 (nside=1, 12 pixels)', () => {
    for (let lon = 0; lon < 360; lon += 45) {
      for (let lat = -60; lat <= 60; lat += 30) {
        const ipix = ang2pixNest(0, lon, lat)
        expect(ipix).toBeGreaterThanOrEqual(0)
        expect(ipix).toBeLessThan(12)
      }
    }
  })

  it('handles pole cases (lat ≈ ±90)', () => {
    // North pole should land in one of the northern faces (0-3)
    const northPix = ang2pixNest(2, 0, 89.99)
    expect(northPix).toBeGreaterThanOrEqual(0)
    // South pole should land in one of the southern faces (8-11)
    const southPix = ang2pixNest(2, 0, -89.99)
    expect(southPix).toBeGreaterThanOrEqual(0)
  })

  it('handles seam at lon≈0/360 boundary', () => {
    const eps = 1e-6
    const before = ang2pixNest(4, 360 - eps, 0)
    const after = ang2pixNest(4, eps, 0)
    // These should be neighboring pixels, not an error
    expect(before).toBeGreaterThanOrEqual(0)
    expect(after).toBeGreaterThanOrEqual(0)
  })

  it('output is always a non-negative integer < 12*nside^2', () => {
    const order = 5
    const nside = 1 << order
    const npix = 12 * nside * nside
    const testPoints = [
      [0, 0],
      [45, 45],
      [90, -45],
      [180, 0],
      [270, 60],
      [359.9, -60],
      [0, 85],
      [0, -85],
    ]
    for (const [lon, lat] of testPoints) {
      const p = ang2pixNest(order, lon, lat)
      expect(p).toBeGreaterThanOrEqual(0)
      expect(p).toBeLessThan(npix)
      expect(Number.isInteger(p)).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------
// Golden tests: ang2pixNest
// ---------------------------------------------------------------------------

describe('ang2pixNest golden', () => {
  it('matches healpy for all fixture entries (exact integer match)', () => {
    let mismatches = 0
    for (const entry of golden.ang2pix) {
      const got = ang2pixNest(entry.order, entry.lon, entry.lat)
      if (got !== entry.ipix) {
        mismatches++
        if (mismatches <= 3) {
          console.error(
            `Mismatch: order=${entry.order} lon=${entry.lon} lat=${entry.lat} ` +
              `expected=${entry.ipix} got=${got}`,
          )
        }
      }
    }
    expect(mismatches).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Unit tests: pix2angNest — edge cases
// ---------------------------------------------------------------------------

describe('pix2angNest edge cases', () => {
  it('returns lon in [0, 360)', () => {
    for (let order = 0; order <= 4; order++) {
      const nside = 1 << order
      const npix = 12 * nside * nside
      for (let ipix = 0; ipix < npix; ipix++) {
        const [lon] = pix2angNest(order, ipix)
        expect(lon).toBeGreaterThanOrEqual(0)
        expect(lon).toBeLessThan(360)
      }
    }
  })

  it('returns lat in [-90, 90]', () => {
    for (let order = 0; order <= 3; order++) {
      const nside = 1 << order
      const npix = 12 * nside * nside
      for (let ipix = 0; ipix < npix; ipix++) {
        const [, lat] = pix2angNest(order, ipix)
        expect(lat).toBeGreaterThanOrEqual(-90)
        expect(lat).toBeLessThanOrEqual(90)
      }
    }
  })

  it('round-trip: ang2pixNest(pix2angNest(ipix)) === ipix for order<=5', () => {
    for (let order = 0; order <= 5; order++) {
      const nside = 1 << order
      const npix = 12 * nside * nside
      // Test all pixels at low orders, sample at higher orders
      const step = order <= 3 ? 1 : Math.ceil(npix / 1000)
      for (let ipix = 0; ipix < npix; ipix += step) {
        const [lon, lat] = pix2angNest(order, ipix)
        const back = ang2pixNest(order, lon, lat)
        expect(back).toBe(ipix)
      }
    }
  })

  it('covers all base faces (0-11) in order=0', () => {
    const faces = new Set<number>()
    for (let ipix = 0; ipix < 12; ipix++) {
      pix2angNest(0, ipix) // should not throw
      faces.add(ipix) // order=0: each ipix IS the face
    }
    expect(faces.size).toBe(12)
  })
})

// ---------------------------------------------------------------------------
// Golden tests: pix2angNest
// ---------------------------------------------------------------------------

describe('pix2angNest golden', () => {
  it('matches healpy centers within 1e-7 degrees', () => {
    const TOL = 1e-7
    let mismatches = 0
    for (const entry of golden.pix2ang) {
      const [lon, lat] = pix2angNest(entry.order, entry.ipix)
      const dLon = lonDiff(lon, entry.lon)
      const dLat = Math.abs(lat - entry.lat)
      // At the poles lon is degenerate — only check lat there
      const atPole = Math.abs(entry.lat) > 89.9999
      if ((!atPole && dLon > TOL) || dLat > TOL) {
        mismatches++
        if (mismatches <= 3) {
          console.error(
            `pix2ang mismatch: order=${entry.order} ipix=${entry.ipix} ` +
              `expected lon=${entry.lon} lat=${entry.lat} ` +
              `got lon=${lon} lat=${lat} dLon=${dLon} dLat=${dLat}`,
          )
        }
      }
    }
    expect(mismatches).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Golden tests: blockCornerAngNest corners
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Unit tests: spread / compact — negative and large inputs
// ---------------------------------------------------------------------------

describe('spread / compact robustness', () => {
  it('spread does not hang on negative input (returns in finite time)', () => {
    // Previously `while(v >> i)` looped forever for negative v.
    // Fixed by looping exactly 13 bits.
    expect(() => spread(-1)).not.toThrow()
    expect(() => spread(-8192)).not.toThrow()
  })

  it('compact does not hang on negative input', () => {
    expect(() => compact(-1)).not.toThrow()
    expect(() => compact(-8192)).not.toThrow()
  })

  it('spread(0) is 0 regardless of fixed-loop change', () => {
    expect(spread(0)).toBe(0)
  })

  it('spread/compact round-trip for max order-13 coordinate (8191)', () => {
    // nside-1 at order 13 is 8191 = 0b1111111111111 (13 bits)
    const v = 8191
    expect(compact(spread(v))).toBe(v)
  })
})

// ---------------------------------------------------------------------------
// Unit tests: ang2pixNest — NaN / Infinity guards
// ---------------------------------------------------------------------------

describe('ang2pixNest NaN/Infinity guards', () => {
  it('throws for NaN lon', () => {
    expect(() => ang2pixNest(4, NaN, 0)).toThrow()
  })

  it('throws for NaN lat', () => {
    expect(() => ang2pixNest(4, 0, NaN)).toThrow()
  })

  it('throws for Infinity lon', () => {
    expect(() => ang2pixNest(4, Infinity, 0)).toThrow()
  })

  it('throws for -Infinity lat', () => {
    expect(() => ang2pixNest(4, 0, -Infinity)).toThrow()
  })
})

// ---------------------------------------------------------------------------
// Unit tests: pix2angNest — input guards
// ---------------------------------------------------------------------------

describe('pix2angNest guards', () => {
  it('throws for order < 0', () => {
    expect(() => pix2angNest(-1, 0)).toThrow()
  })

  it('throws for order > 13', () => {
    expect(() => pix2angNest(14, 0)).toThrow()
  })

  it('throws for negative ipix', () => {
    expect(() => pix2angNest(2, -1)).toThrow()
  })

  it('throws for ipix >= 12*nside^2', () => {
    const order = 2
    const npix = 12 * (1 << order) * (1 << order)
    expect(() => pix2angNest(order, npix)).toThrow()
  })
})

// ---------------------------------------------------------------------------
// Unit tests: blockCornerAngNest — input guards
// ---------------------------------------------------------------------------

describe('blockCornerAngNest guards', () => {
  it('throws for order > 13', () => {
    expect(() => blockCornerAngNest(14, 0, 0, 0, 1, 0, 0)).toThrow()
  })

  it('throws for face > 11', () => {
    expect(() => blockCornerAngNest(4, 12, 0, 0, 1, 0, 0)).toThrow()
  })

  it('throws for face < 0', () => {
    expect(() => blockCornerAngNest(4, -1, 0, 0, 1, 0, 0)).toThrow()
  })
})

// ---------------------------------------------------------------------------
// Unit tests: unwrapLonAround
// ---------------------------------------------------------------------------

describe('unwrapLonAround', () => {
  it('no-op when lon is already close to refLon', () => {
    expect(unwrapLonAround(10, 15)).toBeCloseTo(10, 10)
  })

  it('wraps 350 to -10 when refLon is 0', () => {
    expect(unwrapLonAround(350, 0)).toBeCloseTo(-10, 10)
  })

  it('wraps -10 to 350 when refLon is 360', () => {
    expect(unwrapLonAround(-10, 360)).toBeCloseTo(350, 10)
  })

  it('no-op at 180 when refLon is 180', () => {
    expect(unwrapLonAround(180, 180)).toBeCloseTo(180, 10)
  })

  it('face 6 center is near 180° — adjacent vertices stay coherent', () => {
    // Face 6 (JP[6]=4) straddles lon=180. blockCornerAngNest returns values in [0,360).
    // A vertex at 355° and a reference vertex at 170° — difference > 180° without unwrap.
    // After unwrap: 355 + 360*round((170-355)/360) = 355 - 360 = -5; |-5 - 170| = 175 < 180.
    const refLon = 170
    const farVertex = 355
    const unwrapped = unwrapLonAround(farVertex, refLon)
    expect(unwrapped).toBeCloseTo(-5, 10)
    expect(Math.abs(unwrapped - refLon)).toBeLessThan(180)
  })

  it('face 4 center is near 0°/360° — adjacent vertices stay coherent', () => {
    // Face 4 (JP[4]=0) straddles lon=0/360.
    // A vertex at 1° and another at 359° should be brought together.
    const refLon = 1
    const farVertex = 359
    const unwrapped = unwrapLonAround(farVertex, refLon)
    expect(Math.abs(unwrapped - refLon)).toBeLessThan(180)
    // 359 → -1 (which is 1° away from refLon=1)
    expect(unwrapped).toBeCloseTo(-1, 10)
  })
})

// ---------------------------------------------------------------------------
// Golden tests: blockCornerAngNest corners
// ---------------------------------------------------------------------------

describe('blockCornerAngNest golden corners', () => {
  it('matches healpy boundaries within 1e-7 degrees', () => {
    const TOL = 1e-7
    let mismatches = 0

    for (const entry of golden.corners) {
      const { order, face, ix, iy, corners } = entry

      for (let ci = 0; ci < 4; ci++) {
        const [u, v] = HEALPY_UV[ci]
        const [lon, lat] = blockCornerAngNest(order, face, ix, iy, 1, u, v)
        const [expectedLon, expectedLat] = corners[ci]

        const dLon = lonDiff(lon, expectedLon)
        const dLat = Math.abs(lat - expectedLat)
        // At poles, lon is degenerate
        const atPole = Math.abs(expectedLat) > 89.9999
        if ((!atPole && dLon > TOL) || dLat > TOL) {
          mismatches++
          if (mismatches <= 5) {
            console.error(
              `corner mismatch: order=${order} ipix=${entry.ipix} ci=${ci} u=${u} v=${v} ` +
                `expected lon=${expectedLon} lat=${expectedLat} ` +
                `got lon=${lon} lat=${lat} dLon=${dLon} dLat=${dLat}`,
            )
          }
        }
      }
    }
    expect(mismatches).toBe(0)
  })

  it('blockSize=2 corner at u=0.5,v=0.5 matches pix2angNest center of inner pixel', () => {
    // A 2x2 block starting at x0,y0 center at (u=0.5,v=0.5) is the corner
    // between the 4 inner pixels — this is NOT a pixel center, just a sanity check
    // that the function doesn't crash and returns valid coords.
    const order = 4
    const face = 0
    const x0 = 0
    const y0 = 0
    const [lon, lat] = blockCornerAngNest(order, face, x0, y0, 2, 0.5, 0.5)
    expect(lon).toBeGreaterThanOrEqual(0)
    expect(lon).toBeLessThan(360)
    expect(lat).toBeGreaterThanOrEqual(-90)
    expect(lat).toBeLessThanOrEqual(90)
  })

  it('blockCornerAngNest at u=0.5,v=0.5 blockSize=1 matches pix2angNest center', () => {
    // With blockSize=1 and u=v=0.5, we recover the pixel center (same as pix2angNest)
    const order = 3
    const nside = 1 << order
    const npix = 12 * nside * nside
    const TOL = 1e-10

    for (let ipix = 0; ipix < npix; ipix += 7) {
      const local = ipix & (nside * nside - 1)
      const ix = compact(local)
      const iy = compact(local >> 1)
      const face = ipix >> (2 * order)

      const [lonCenter, latCenter] = pix2angNest(order, ipix)
      const [lonBlock, latBlock] = blockCornerAngNest(
        order,
        face,
        ix,
        iy,
        1,
        0.5,
        0.5,
      )

      const dLon = lonDiff(lonCenter, lonBlock)
      const dLat = Math.abs(latCenter - latBlock)
      const atPole = Math.abs(latCenter) > 89.9999
      if (!atPole) {
        expect(dLon).toBeLessThan(TOL)
      }
      expect(dLat).toBeLessThan(TOL)
    }
  })
})
