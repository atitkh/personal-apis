// Names from the map: their icon, colour and distance, and one line of a list of them.
import { type Icon, IconBarbell, IconBed, IconBeer, IconBook, IconBuilding, IconBuildingBank, IconBuildingChurch, IconBus, IconCar, IconCoffee, IconGasStation, IconHeartbeat, IconHome, IconMapPin, IconSchool, IconShoppingBag, IconTicket, IconToolsKitchen2, IconTrees } from '@tabler/icons-react';
import { miles } from './whereabouts';

// By the kind of the point on the map; the first that fits. The last is the kind of a saved place, as services/mapNames.js has it.
const LOOKS: [RegExp, Icon, string, string][] = [
  [/bakery|confectionery|pastry/, IconCoffee, '#ffc861', 'store'],
  [/cafe|coffee|ice_cream/, IconCoffee, '#ffc861', 'cafe'],
  [/^bar$|^pub$|biergarten|nightclub/, IconBeer, '#e58bff', 'bar'],
  [/restaurant|fast_food|food_court/, IconToolsKitchen2, '#ff9f5a', 'restaurant'],
  [/book/, IconBook, '#8f9bff', 'store'],
  [/library/, IconBook, '#8f9bff', 'other'],
  [/school|college|university|kindergarten|campus/, IconSchool, '#b795ff', 'campus'],
  [/park$|garden|forest|wood|nature|playground|zoo/, IconTrees, '#7ff0c2', 'park'],
  [/station|airport|aerodrome|terminal|ferry|bus|tram|subway|train/, IconBus, '#6fb7ff', 'transit'],
  [/hospital|clinic|doctor|dentist|pharmacy|veterinary/, IconHeartbeat, '#ff8fc7', 'health'],
  [/fuel/, IconGasStation, '#c7d36f', 'fuel'],
  [/car|parking|charging/, IconCar, '#a9b4d0', 'other'],
  [/gym|fitness|sport|pitch|stadium|swimming/, IconBarbell, '#4fd0e6', 'gym'],
  [/hotel|motel|hostel|guest_house/, IconBed, '#8f9bff', 'hotel'],
  [/cinema|theatre|museum|gallery|arts_centre|bowling|amusement|theme_park|attraction/, IconTicket, '#f2a0e0', 'leisure'],
  [/worship|temple|church|mosque|monastery|shrine/, IconBuildingChurch, '#e8c48a', 'worship'],
  [/bank|townhall|courthouse|government/, IconBuildingBank, '#a9b4d0', 'other'],
  [/shop|store|market|mall|supermarket|grocery|convenience|retail/, IconShoppingBag, '#7ff0c2', 'store'],
  [/house|residential|apartment|home/, IconHome, '#7c86ff', 'other'],
  [/building|office/, IconBuilding, '#a9b4d0', 'other'],
];
const lookOf = (kind: string | null) => {
  const found = LOOKS.find(([words]) => words.test(kind ?? ''));
  return found ? { icon: found[1], colour: found[2], placeKind: found[3] } : { icon: IconMapPin, colour: '#a9b4d0', placeKind: 'other' };
};
export const placeKindOf = (kind: string | null) => lookOf(kind).placeKind;

/** Feet close by, miles further away. */
export const howFar = (metres: number) => { const feet = metres * 3.28084; return feet < 1000 ? `${Math.max(10, Math.round(feet / 10) * 10)} ft` : miles(metres); };

export function PoiIcon({ kind, size = 18 }: { kind: string | null; size?: number }) {
  const { icon: Icon, colour } = lookOf(kind);
  return <span className="sq-icon" style={{ background: colour }}><Icon size={size} stroke={1.9} /></span>;
}

export function PoiLine({ name, kind, address, end }: { name: string; kind: string | null; address?: string | null; end?: string }) {
  return (
    <>
      <PoiIcon kind={kind} />
      <span className="sq-name"><b>{name}</b><small>{[kind?.replace(/_/g, ' '), address].filter(Boolean).join(', ')}</small></span>
      {end && <small>{end}</small>}
    </>
  );
}
