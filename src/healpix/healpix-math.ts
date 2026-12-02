/**
 * Pure TypeScript HEALPix math: NESTED pixel scheme.
 *
 * Implements ang2pixNest / pix2angNest / blockCornerAngNest / unwrapLonAround
 * using only JavaScript 32-bit integer bitwise ops.
 *
 * Safe for order <= 13: nside = 2^13 = 8192, max id = 12 * 4^13 - 1 = 805,306,367 < 2^30.
 *
 * Reference: Python healpy implementation / HEALPix paper (Górski et al. 2005).
 */

// Face constants (see HEALPix paper appendix)
const JR = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]
const JP = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7] // face meridians (degrees): 45,135,225,315,0,90,180,270,45,135,225,315

/** Interleave bits of v: 0b11 -> 0b0101. Loops exactly 13 bits to avoid hanging on negative input. */
export function spread(v: number): number {
  let out = 0
  for (let i = 0; i < 13; i++) {
    out |= ((v >> i) & 1) << (2 * i)
  }
  return out
}

/** De-interleave even bits: 0b0101 -> 0b11 (inverse of spread). Loops exactly 13 bits. */
export function compact(v: number): number {
  let out = 0
  for (let i = 0; i < 13; i++) {
    out |= ((v >> (2 * i)) & 1) << i
  }
  return out
}

/**
 * Shared projection: face-local normalized coordinates (fx, fy) in [0,1]² → (lonDeg, latDeg).
 * fx = (x + u) / nside, fy = (y + v) / nside where x,y are integer cell coords and u,v offsets.
 */
function _fxyToLonLat(face: number, fx: number, fy: number): [number, number] {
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

/**
 * Convert (lon_deg, lat_deg) to NESTED HEALPix cell id at given order.
 * Throws if order > 13, order < 0, lat out of [-90, 90], or non-finite input.
 * Uses JavaScript 32-bit integer bitwise ops (safe because order<=13 means ids<2^30).
 */
export function ang2pixNest(
  order: number,
  lonDeg: number,
  latDeg: number
): number {
  if (!Number.isFinite(lonDeg) || !Number.isFinite(latDeg)) {
    throw new Error(
      `lon and lat must be finite numbers, got lon=${lonDeg} lat=${latDeg}`
    )
  }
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
  if (order < 0 || order > 13) {
    throw new Error(`order must be in [0, 13], got ${order}`)
  }
  const nside = 1 << order
  const nsideSquared = nside * nside
  if (ipix < 0 || ipix >= 12 * nsideSquared) {
    throw new Error(`ipix out of range for order ${order}: got ${ipix}`)
  }

  const face = ipix >> (2 * order)
  const local = ipix & (nsideSquared - 1)

  // +0.5 center offset
  const fx = (compact(local) + 0.5) / nside
  const fy = (compact(local >> 1) + 0.5) / nside

  return _fxyToLonLat(face, fx, fy)
}

/**
 * Compute WGS84 (lon, lat) coordinates of a fractional block corner at (u, v) in [0,1]x[0,1]
 * within the 2^m x 2^m block starting at cell `base` = face*nside^2 + spread(x0) + 2*spread(y0).
 * u,v are fractional coordinates within the block (not integer cell coordinates).
 * Returns [lonDeg, latDeg]; lonDeg in [0, 360).
 * No +0.5 center offset; this is for mesh vertex corners.
 * Guard s -> 0 at the poles.
 *
 * Antimeridian / seam note: face 6 (JP[6]=4) has its X centre at lon=180° and straddles the
 * antimeridian. blockCornerAngNest returns lonDeg in [0, 360) for all faces. When building a
 * mesh across face 6, use unwrapLonAround() on each vertex longitude to keep the mesh coherent
 * before passing to splitAntimeridianTriangles() (which expects lon in [-180, 180]).
 */
export function blockCornerAngNest(
  order: number,
  face: number,
  x0: number,
  y0: number,
  blockSize: number,
  u: number,
  v: number
): [number, number] {
  if (order < 0 || order > 13) {
    throw new Error(`order must be in [0, 13], got ${order}`)
  }
  if (face < 0 || face > 11) {
    throw new Error(`face must be in [0, 11], got ${face}`)
  }
  const nside = 1 << order

  // No +0.5 center offset — these are corner coordinates, not centers
  const fx = (x0 + u * blockSize) / nside
  const fy = (y0 + v * blockSize) / nside

  return _fxyToLonLat(face, fx, fy)
}

/**
 * Adjust lon (degrees, any range) to be within 180° of refLon.
 * Use this to keep mesh vertex longitudes coherent across the antimeridian.
 * Example: unwrapLonAround(350, 10) => -10 (350° is 360° away from 10°, adjust to -10°).
 */
export function unwrapLonAround(lon: number, refLon: number): number {
  return lon + 360 * Math.round((refLon - lon) / 360)
}
