// The colour of a place on the map and in the time bars, by its kind.
const BY_KIND: Record<string, string> = {
  home: '#7c86ff', campus: '#b795ff', family: '#ff8fc7', friend: '#4fd0e6', store: '#ff9f5a', transit: '#6fb7ff', other: '#a9b4d0',
};
export const PLACE_KINDS = Object.keys(BY_KIND);
export const NEW_SPOT = '#ffc861'; // no name yet

export const placeColour = (v: { name: string | null; place_kind: string | null }) => (!v.name ? NEW_SPOT : BY_KIND[v.place_kind ?? 'transit'] ?? BY_KIND.other); // a name without a kind is an airport
