import { useEffect } from 'react'
import type { Dataset, ControlsProps } from './types'
import { Slider } from '../components/shared-controls'
import { useAppStore } from '../lib/store'

// Served by a local file server (port 3457) because Next.js blocks dotfiles
// (.zattrs, .zarray) from its /public static serving.
// In production: use a CDN or S3 bucket. Local dev: `node demo/zarr-server.js`
const ZARR_BASE = 'http://localhost:3457'
const PYRAMID_SOURCE = `${ZARR_BASE}/pyramid.zarr`
const LATLON_REF_SOURCE = `${ZARR_BASE}/latlon-ref.zarr`

// pyramid.zarr: order 5, variable=tas, shape=(3,12288), 3 synthetic time steps
// latlon-ref.zarr: regular lat/lon grid of same analytic field, for visual comparison

type HealpixState = { time: number; showRef: boolean }

const Controls = ({ state, setState }: ControlsProps<HealpixState>) => {
  const setClim = useAppStore((s) => s.setClim)
  const setColormap = useAppStore((s) => s.setColormap)

  useEffect(() => {
    setColormap('eodc')
    setClim([0, 25])
  }, [])

  return (
    <Slider
      label='Time step'
      value={state.time}
      min={0}
      max={2}
      step={1}
      onChange={(time) => setState({ time })}
    />
  )
}

export const healpixPyramid: Dataset<HealpixState> = {
  id: 'healpix-pyramid',
  source: PYRAMID_SOURCE,
  variable: 'tas',
  clim: [0, 25],
  colormap: 'eodc',
  zarrVersion: 2,
  center: [0, 20],
  zoom: 2,
  info: 'HEALPix Pyramid (order 5, synthetic)',
  sourceInfo:
    'Synthetic temperature-like field on a HEALPix NESTED grid, order 5 (nside=32, 12288 cells). ' +
    'Stored as pyramid.zarr with multiscales.layout per zarr-conventions DGGS proposal.',
  defaultState: { time: 0, showRef: false },
  Controls,
  buildLayerProps: (state) => ({
    selector: { time: { selected: state.time, type: 'index' } },
  }),
}

// latlon-ref.zarr: regular rectilinear grid for comparison (same analytic field, no HEALPix)
export const healpixLatLonRef: Dataset<Record<string, never>> = {
  id: 'healpix-latlon-ref',
  source: LATLON_REF_SOURCE,
  variable: 'tas',
  clim: [0, 25],
  colormap: 'eodc',
  zarrVersion: 2,
  bounds: [-180, -90, 180, 90],
  center: [0, 20],
  zoom: 2,
  info: 'Lat/Lon reference (same analytic field)',
  sourceInfo:
    'Same analytic field as the HEALPix pyramid on a regular 180×360 lat/lon grid. ' +
    'Use as a visual ground-truth reference for the HEALPix rendering.',
  defaultState: {},
  Controls: () => null,
  buildLayerProps: () => ({ selector: {} }),
}
