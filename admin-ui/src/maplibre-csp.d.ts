// MapLibre's build for a strict CSP has no types of its own; WorldMap.tsx types it as 'maplibre-gl'.
declare module 'maplibre-gl/dist/maplibre-gl-csp' {
  const maplibre: unknown;
  export default maplibre;
}
