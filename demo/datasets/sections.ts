export type SelectorSection = {
  label: string
  description: string
  datasetIds: string[]
}

export const SELECTOR_SECTIONS: SelectorSection[] = [
  {
    label: 'Sentinel-5P',
    description:
      'Sentinel-5P TROPOMI daily composites in EQUI7GRID Europe projection (EPSG:27704), 10km resolution.',
    datasetIds: ['sentinel5p-equi7grid'],
  },
  {
    label: 'GeoSphere Austria',
    description:
      'Gridded meteorological and climate datasets over Austria by GeoSphere Austria in Austria Lambert projection, 1km resolution.',
    datasetIds: ['inca', 'spartacus'],
  },
  {
    label: 'Sentinel-1 ARD',
    description:
      'Sentinel-1 backscatter datacube (S1-WIZSARD) in EQUI7GRID Europe projection, Austria extent, with 10-level multiscale pyramid.',
    datasetIds: ['s1-ard-at'],
  },
  {
    label: 'HEALPix (local dev)',
    description:
      'Synthetic temperature-like field on HEALPix NESTED grids. ' +
      'Requires the local zarr dev server: node demo/zarr-server.js',
    datasetIds: ['healpix-pyramid', 'healpix-latlon-ref'],
  },
  {
    label: 'DestinE ClimateDT Austria (HEALPix cells)',
    description:
      'DestinE Climate DT gen2 datasets on IFS-FESOM land-surface grid (HEALPix NESTED order 9, ~12.7 km). ' +
      'Sparse Austria extract (517 cells). Requires EODC proxy access.',
    datasetIds: ['austria-gen2-2t', 'austria-gen2-vsw'],
  },
  {
    label: 'HEALPix cells — order 10 (local dev)',
    description:
      'Synthetic temperature on IFS-NEMO Austria HEALPix NESTED order 10 (nside=1024, ~6.4 km, 2 067 cells). ' +
      'Requires: python scripts/healpix/serve_order10.py',
    datasetIds: ['order10-nemo-synthetic'],
  },
]
