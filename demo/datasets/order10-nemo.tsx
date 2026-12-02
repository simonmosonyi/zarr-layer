/**
 * Synthetic order-10 HEALPix cells dataset for local headless testing.
 *
 * Source: /tmp/healpix-order10-sample.zarr   (built by scripts/healpix/build_order10_sample.py)
 * Served on http://localhost:3458 by scripts/healpix/serve_order10.py
 *
 * Geometry: IFS-NEMO Austria extract, N=2 067 cells, order 10, nside=1024, ~6.4 km.
 * Variable: 2t  shape [1, 10, 2 067]  synthetic temperature (K).
 * Chunks: [1, 1, 2 067].
 */

import { useEffect } from 'react'
import type { Dataset, ControlsProps } from './types'
import { Slider } from '../components/shared-controls'
import { useAppStore } from '../lib/store'

const ORDER10_SOURCE = 'http://localhost:3458'
const N_TIMES = 10

type State = { time: number }

const Controls = ({ state, setState }: ControlsProps<State>) => {
  const setClim = useAppStore((s) => s.setClim)
  const setColormap = useAppStore((s) => s.setColormap)

  useEffect(() => {
    setColormap('reds')
    setClim([270, 285])
  }, [])

  return (
    <Slider
      label={`Time step: ${state.time}`}
      value={state.time}
      min={0}
      max={N_TIMES - 1}
      step={1}
      onChange={(time) => setState({ time })}
    />
  )
}

export const order10NemoSynthetic: Dataset<State> = {
  id: 'order10-nemo-synthetic',
  source: ORDER10_SOURCE,
  variable: '2t',
  clim: [270, 285] as [number, number],
  colormap: 'reds',
  zarrVersion: 3,
  center: [13.5, 47.5] as [number, number],
  zoom: 7,
  info: 'Synthetic order-10 HEALPix cells — IFS-NEMO Austria (N=2 067, local dev)',
  sourceInfo:
    'Synthetic 2 m temperature on IFS-NEMO Austria HEALPix NESTED order 10 (nside=1024, ~6.4 km). ' +
    '2 067 cells, 10 time steps. Requires local server: python scripts/healpix/serve_order10.py',
  healpixCells: { order: 10 },
  defaultState: { time: 0 },
  Controls,
  buildLayerProps: (state) => ({
    selector: {
      realization: { selected: 0, type: 'index' as const },
      time: { selected: state.time, type: 'index' as const },
    },
  }),
}
