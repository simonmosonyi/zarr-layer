/**
 * Pure TypeScript HEALPix math: NESTED pixel scheme.
 *
 * Implements ang2pixNest / pix2angNest / blockCornerAngNest using only
 * JavaScript 32-bit integer bitwise ops (safe for order <= 13, max id < 2^29).
 *
 * Reference: Python healpy implementation / HEALPix paper (Górski et al. 2005).
 */

// Face constants (see HEALPix paper appendix)
const JR = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]
const JP = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7]

/** Interleave bits of v: 0b11 -> 0b0101 */
export function spread(v: number): number {
  let out = 0
  let i = 0
  while (v >> i) {
    out |= ((v >> i) & 1) << (2 * i)
    i += 1
  }
  return out
}

/** De-interleave even bits: 0b0101 -> 0b11 (inverse of spread) */
export function compact(v: number): number {
  let out = 0
  let i = 0
  while (v >> (2 * i)) {
    out |= ((v >> (2 * i)) & 1) << i
    i += 1
  }
  return out
}

/**
 * Convert (lon_deg, lat_deg) to NESTED HEALPix cell id at given order.
 * Throws if order > 13 or if lat/lon is out of range.
 * Uses JavaScript 32-bit integer bitwise ops (safe because order<=13 means ids<2^29).
 */
export function ang2pixNest(
  order: number,
  lonDeg: number,
  latDeg: number,
): number {
  if (order > 13) {
    throw new Error(`order must be <= 13, got ${order}`)
  }
  if (order < 0) {
    throw new Error(`order must be >= 0, got ${order}`)
  }
  if (latDeg < -90 || latDeg > 90) {
    throw new Error(`lat must be in [-90, 90], got ${latDeg}`)
  }

  const nside = 1 << order
  const z = Math.sin((latDeg * Math.PI) / 180)
  const za = Math.abs(z)
  const lonRad = ((lonDeg * Math.PI) / 180) % (2 * Math.PI)
  const lonRadPos = lonRad < 0 ? lonRad + 2 * Math.PI : lonRad
  const tt = lonRadPos / (Math.PI / 2)

  let face: number, ix: number, iy: number

  if (za <= 2 / 3) {
    // equatorial belt
    const t1 = nside * (0.5 + tt)
    const t2 = nside * z * 0.75
    const jp = Math.floor(t1 - t2)
    const jm = Math.floor(t1 + t2)
    const ifp = jp >> order
    const ifm = jm >> order
    if (ifp === ifm) {
      face = ifp | 4
    } else if (ifp < ifm) {
      face = ifp
    } else {
      face = ifm + 8
    }
    ix = jm & (nside - 1)
    iy = nside - (jp & (nside - 1)) - 1
  } else {
    // polar caps
    const ntt = Math.min(3, Math.floor(tt))
    const tp = tt - ntt
    const tmp = nside * Math.sqrt(3 * (1 - za))
    const jp = Math.min(Math.floor(tp * tmp), nside - 1)
    const jm = Math.min(Math.floor((1 - tp) * tmp), nside - 1)
    if (z >= 0) {
      face = ntt
      ix = nside - jm - 1
      iy = nside - jp - 1
    } else {
      face = ntt + 8
      ix = jp
      iy = jm
    }
  }

  return (face << (2 * order)) + spread(ix) + (spread(iy) << 1)
}

/**
 * Convert NESTED cell id to (lonDeg, latDeg) of its CENTER.
 * Returns [lonDeg, latDeg] in degrees; lonDeg in [0, 360).
 */
export function pix2angNest(order: number, ipix: number): [number, number] {
  const nside = 1 << order
  const nsideSquared = nside * nside
  const face = ipix >> (2 * order)
  const local = ipix & (nsideSquared - 1)

  const fx = (compact(local) + 0.5) / nside
  const fy = (compact(local >> 1) + 0.5) / nside

  const q = Math.PI / 4
  const Xc = JP[face] * q
  const Yc = (3 - JR[face]) * q

  const X = Xc + q * (fx - fy)
  const Y = Yc - q + q * (fx + fy)

  let z: number, lon: number

  if (Math.abs(Y) <= q) {
    // equatorial belt
    z = (8 * Y) / (3 * Math.PI)
    lon = X
  } else {
    // polar regions
    const s = 2 - (4 * Math.abs(Y)) / Math.PI
    z = Math.sign(Y) * (1 - (s * s) / 3)
    const xc = (Math.PI / 2) * (Math.floor(X / (Math.PI / 2)) + 0.5)
    lon = xc + (X - xc) / s
  }

  const lonDeg = ((lon % (2 * Math.PI)) * 180) / Math.PI
  const lonDegPos = lonDeg < 0 ? lonDeg + 360 : lonDeg
  const latDeg = (Math.asin(z) * 180) / Math.PI

  return [lonDegPos, latDeg]
}

/**
 * Compute WGS84 (lon, lat) coordinates of a fractional block corner at (u, v) in [0,1]x[0,1]
 * within the 2^m x 2^m block starting at cell `base` = face*nside^2 + spread(x0) + 2*spread(y0).
 * u,v are fractional coordinates within the block (not integer cell coordinates).
 * Returns [lonDeg, latDeg]; lonDeg in [0, 360).
 * No +0.5 center offset; this is for mesh vertex corners.
 * Guard s -> 0 at the poles.
 */
export function blockCornerAngNest(
  order: number,
  face: number,
  x0: number,
  y0: number,
  blockSize: number,
  u: number,
  v: number,
): [number, number] {
  const nside = 1 << order

  // No +0.5 center offset — these are corner coordinates, not centers
  const fx = (x0 + u * blockSize) / nside
  const fy = (y0 + v * blockSize) / nside

  const q = Math.PI / 4
  const Xc = JP[face] * q
  const Yc = (3 - JR[face]) * q

  const X = Xc + q * (fx - fy)
  const Y = Yc - q + q * (fx + fy)

  let z: number, lon: number

  if (Math.abs(Y) <= q) {
    // equatorial belt
    z = (8 * Y) / (3 * Math.PI)
    lon = X
  } else {
    // polar regions — guard against s -> 0 near pole
    const s = Math.max(2 - (4 * Math.abs(Y)) / Math.PI, 1e-10)
    z = Math.sign(Y) * (1 - (s * s) / 3)
    const xc = (Math.PI / 2) * (Math.floor(X / (Math.PI / 2)) + 0.5)
    lon = xc + (X - xc) / s
  }

  const lonDeg = ((lon % (2 * Math.PI)) * 180) / Math.PI
  const lonDegPos = lonDeg < 0 ? lonDeg + 360 : lonDeg
  const latDeg = (Math.asin(Math.max(-1, Math.min(1, z))) * 180) / Math.PI

  return [lonDegPos, latDeg]
}
