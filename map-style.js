// Reduced map style for the tour card (Sub PRD F-01, D-14): OpenStreetMap data as
// vector tiles from OpenFreeMap, drawn in the app's brown and amber.
// MapLibre runs one zoom level below Leaflet here (512 px tiles), so zoom 14 is Leaflet's 15.
// Only what helps walking: water, parks, buildings, streets and street names.
// No POI symbols, no place names, no railways, no boundaries.

const OFM = 'https://tiles.openfreemap.org';
const C = {
  land: '#1d140c', water: '#13232b', waterName: '#5d7f8c', green: '#1f2414', building: '#271b11',
  path: '#33251a', minor: '#3a2a1b', major: '#4f3a20', majorCase: '#24180d', label: '#b49f80', halo: '#1d140c',
};
const line = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const poly = ['match', ['geometry-type'], ['MultiPolygon', 'Polygon'], true, false];
const cls = (...c) => ['match', ['get', 'class'], c, true, false];
const surface = ['!=', ['get', 'brunnel'], 'tunnel'];
const width = (a, b) => ['interpolate', ['exponential', 1.5], ['zoom'], 13, a, 19, b];
const name = ['coalesce', ['get', 'name:de'], ['get', 'name']];

export const MAP_STYLE = {
  version: 8,
  glyphs: OFM + '/fonts/{fontstack}/{range}.pbf',
  sources: { omt: { type: 'vector', url: OFM + '/planet' } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': C.land } },
    { id: 'green', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['all', poly, cls('park', 'cemetery')], paint: { 'fill-color': C.green } },
    { id: 'wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['all', poly, cls('wood', 'grass')], paint: { 'fill-color': C.green } },
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', filter: ['all', poly, surface], paint: { 'fill-color': C.water } },
    { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': C.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 16, 1] } },
    { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 14, filter: ['all', line, surface, cls('path', 'pedestrian', 'track')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.path, 'line-width': width(0.8, 4), 'line-dasharray': [2, 1.5] } },
    { id: 'minor', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', line, surface, cls('minor', 'service')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.minor, 'line-width': width(1, 12), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.35, 14, 1] } },
    { id: 'major-case', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', line, surface, cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.majorCase, 'line-width': width(3, 22) } },
    { id: 'major', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', line, surface, cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.major, 'line-width': width(2, 18) } },
    { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'water_name', filter: line, layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 12, 'text-letter-spacing': 0.2 }, paint: { 'text-color': C.waterName, 'text-halo-color': C.water, 'text-halo-width': 1.2 } },
    { id: 'street-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14, filter: ['all', line, cls('trunk', 'primary', 'secondary', 'tertiary', 'minor', 'pedestrian')], layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10, 17, 13], 'text-max-angle': 30 }, paint: { 'text-color': C.label, 'text-halo-color': C.halo, 'text-halo-width': 1.5 } },
  ],
};

export const MAP_ATTRIB = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> '
  + '© <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> '
  + '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a>';
