// The colour of a place on the map and in the time bars, by its kind.
import { kindOf } from './placeKinds';

export const NEW_SPOT = '#ffc861'; // no name yet

export const placeColour = (v: { name: string | null; place_kind: string | null }) => (!v.name ? NEW_SPOT : kindOf(v.place_kind ?? 'transit').colour); // a name without a kind is an airport
