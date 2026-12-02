/**
 * DestinE ClimateDT Austria — gen2 datasets (IFS-FESOM, order 9, N=517 cells).
 *
 * Source: objects.eodc.eu (proxied via /objects-eodc to bypass CORS).
 * Variables: 2t (2 m temperature, 1 realization) and vsw (volumetric soil water,
 * 5 realizations). Shape [realization, time, points] = [1/5, 3499, 517].
 * Time: daily offsets since 2017-01-01T12:00 UTC.
 *
 * Uses HealpixCellsMode (healpixCells option) with order=9.
 * One chunk per time step (0.17 MB for 2t, 0.96 MB for vsw).
 */

import { useEffect } from 'react'
import type { Dataset, ControlsProps } from './types'
import { Slider } from '../components/shared-controls'
import { useAppStore } from '../lib/store'

// zarrita's FetchStore requires an absolute URL (new URL() check).
// Use window.location.origin to route through the Next.js /objects-eodc proxy
// which rewrites to https://objects.eodc.eu (see next.config.js).
const ORIGIN =
  typeof window !== 'undefined'
    ? window.location.origin
    : 'http://localhost:3001'
const PROXY_BASE = `${ORIGIN}/objects-eodc/68e13833a1624f43ba2cac01376a18af:destine-climate-dt`
const GEN2_2T_SOURCE = `${PROXY_BASE}/2t/zarr/IFS_FESOM_story_nudging.zarr/hist`
const GEN2_VSW_SOURCE = `${PROXY_BASE}/vsw/zarr/IFS_FESOM_story_nudging.zarr/cont/1`

// Time axis: 3499 daily steps since 2017-01-01T12:00 UTC
const EPOCH_MS = Date.UTC(2017, 0, 1, 12, 0, 0)
const N_TIMES = 3499

function formatDate(dayIndex: number): string {
  const d = new Date(EPOCH_MS + dayIndex * 86400_000)
  return d.toISOString().slice(0, 10)
}

function dateToIndex(dateStr: string): number {
  const ms = Date.parse(dateStr)
  const idx = Math.round((ms - EPOCH_MS) / 86400_000)
  return Math.max(0, Math.min(N_TIMES - 1, idx))
}

// ---------------------------------------------------------------------------
// 2t: 2 m temperature
// ---------------------------------------------------------------------------

type TempState = { time: number }

const TempControls = ({ state, setState }: ControlsProps<TempState>) => {
  const setClim = useAppStore((s) => s.setClim)
  const setColormap = useAppStore((s) => s.setColormap)

  useEffect(() => {
    setColormap('reds')
    setClim([250, 300])
  }, [])

  return (
    <Slider
      label={`Date: ${formatDate(state.time)}`}
      value={state.time}
      min={0}
      max={N_TIMES - 1}
      step={1}
      onChange={(time) => setState({ time })}
    />
  )
}

export const austriaGen2Temp: Dataset<TempState> = {
  id: 'austria-gen2-2t',
  source: GEN2_2T_SOURCE,
  variable: '2t',
  clim: [250, 300],
  colormap: 'reds',
  zarrVersion: 3,
  center: [13.5, 47.5],
  zoom: 7,
  info: 'DestinE ClimateDT Austria — 2 m temperature (IFS-FESOM, gen2)',
  sourceInfo:
    'IFS-FESOM land-surface on HEALPix NESTED order 9 (nside=512, ~12.7 km). ' +
    'Sparse Austria extract: 517 cells. Daily 2017–2026. ' +
    'Source: DestinE Climate DT gen2, accessed via EODC object store.',
  healpixCells: { order: 9 },
  defaultState: { time: 0 },
  Controls: TempControls,
  buildLayerProps: (state) => ({
    selector: {
      realization: { selected: 0, type: 'index' as const },
      time: { selected: state.time, type: 'index' as const },
    },
  }),
  formatTimeIndex: formatDate,
  reverseTimeIndex: dateToIndex,
  timeDimension: 'time',
  timeStepsPerDay: 1,
}

// ---------------------------------------------------------------------------
// vsw: volumetric soil water (5 realizations)
// ---------------------------------------------------------------------------

type VswState = { time: number; realization: number }

const VswControls = ({ state, setState }: ControlsProps<VswState>) => {
  const setClim = useAppStore((s) => s.setClim)
  const setColormap = useAppStore((s) => s.setColormap)

  useEffect(() => {
    setColormap('blues')
    setClim([0, 0.6])
  }, [])

  return (
    <>
      <Slider
        label={`Date: ${formatDate(state.time)}`}
        value={state.time}
        min={0}
        max={N_TIMES - 1}
        step={1}
        onChange={(time) => setState({ time })}
      />
      <Slider
        label={`Realization: ${state.realization + 1}/5`}
        value={state.realization}
        min={0}
        max={4}
        step={1}
        onChange={(realization) => setState({ realization })}
      />
    </>
  )
}

export const austriaGen2Vsw: Dataset<VswState> = {
  id: 'austria-gen2-vsw',
  source: GEN2_VSW_SOURCE,
  variable: 'vsw',
  clim: [0, 0.6],
  colormap: 'blues',
  zarrVersion: 3,
  center: [13.5, 47.5],
  zoom: 7,
  info: 'DestinE ClimateDT Austria — volumetric soil water (IFS-FESOM, gen2)',
  sourceInfo:
    'IFS-FESOM land-surface on HEALPix NESTED order 9 (nside=512, ~12.7 km). ' +
    'Sparse Austria extract: 517 cells, 5 realizations. Daily 2017–2026. ' +
    'Source: DestinE Climate DT gen2, accessed via EODC object store.',
  healpixCells: { order: 9 },
  defaultState: { time: 0, realization: 0 },
  Controls: VswControls,
  buildLayerProps: (state) => ({
    selector: {
      realization: { selected: state.realization, type: 'index' as const },
      time: { selected: state.time, type: 'index' as const },
    },
  }),
  formatTimeIndex: formatDate,
  reverseTimeIndex: dateToIndex,
  timeDimension: 'time',
  timeStepsPerDay: 1,
}
