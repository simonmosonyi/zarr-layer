/**
 * Detection unit tests for HEALPix ZarrStore metadata reading.
 * Tests the _detectHealpix logic against local test zarr stores
 * using a filesystem-backed AsyncReadable (no HTTP).
 *
 * Stores under test:
 *   pyramid.zarr   — multiscales.layout pattern (orders 3–9)
 *   timeseries.zarr — root dggs.name pattern (single level, order 6)
 *   latlon-ref.zarr — regular lat/lon grid, NOT healpix
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { ZarrStore } from '../zarr-store'

// ---------------------------------------------------------------------------
// Local filesystem store
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE_ROOT = path.resolve(__dirname, '../../demo/public/healpix-test')

/** Minimal AsyncReadable that reads from local zarr v2 file trees. */
function localStore(rootPath: string) {
  return {
    async get(key: string): Promise<Uint8Array | undefined> {
      try {
        const buf = await fs.readFile(path.join(rootPath, key))
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      } catch {
        return undefined
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('pyramid.zarr — multiscales.layout detection', () => {
  it('multiscaleType is healpix', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'pyramid.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.multiscaleType).toBe('healpix')
  })

  it('crs is EPSG:4326', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'pyramid.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.crs).toBe('EPSG:4326')
  })

  it('healpixMeta has orders [3,4,5,6,7,8,9]', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'pyramid.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.healpixMeta?.orders).toEqual([3, 4, 5, 6, 7, 8, 9])
  })

  it('healpixMeta levelPaths start with order_', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'pyramid.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    for (const p of store.healpixMeta?.levelPaths ?? []) {
      expect(p).toMatch(/^order_\d+$/)
    }
  })

  it('shape and chunks come from first level (order_3/tas)', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'pyramid.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    // order_3: nside=8, 12*64=768 cells, chunks=[1,768] (one block per face at order_3)
    expect(store.shape[store.shape.length - 1]).toBe(768)
  })
})

describe('timeseries.zarr — root dggs detection (single-level)', () => {
  it('multiscaleType is healpix', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'timeseries.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.multiscaleType).toBe('healpix')
  })

  it('healpixMeta has single order 6', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'timeseries.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.healpixMeta?.orders).toEqual([6])
    expect(store.healpixMeta?.levelPaths).toEqual(['.'])
  })

  it('shape is [240, 49152]', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'timeseries.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.shape).toEqual([240, 49152])
  })

  it('chunks is [1, 4096]', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'timeseries.zarr')),
      variable: 'tas',
      version: 2,
    })
    await store.initialized
    expect(store.chunks).toEqual([1, 4096])
  })
})

describe('latlon-ref.zarr — not healpix', () => {
  it('multiscaleType is NOT healpix', async () => {
    const store = new ZarrStore({
      customStore: localStore(path.join(FIXTURE_ROOT, 'latlon-ref.zarr')),
      variable: 'tas',
      version: 2,
    })
    // latlon-ref.zarr has no lat/lon coordinate arrays, so _loadSpatialMetadata
    // may throw. Catch it and just check multiscaleType was not set to healpix.
    try {
      await store.initialized
    } catch {
      // expected: no lat/lon coords
    }
    expect(store.multiscaleType).not.toBe('healpix')
  })
})
