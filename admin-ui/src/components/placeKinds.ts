// The kinds of places: one list for the forms, the page of places and the map. The server has the same in services/places.js (KINDS).
import {
  type Icon, IconBarbell, IconBed, IconBeer, IconBriefcase, IconBuildingChurch, IconBuildingStore, IconBus, IconCoffee, IconGasStation, IconHeartbeat, IconHome, IconMapPin, IconSchool, IconTicket,
  IconToolsKitchen2, IconTrees, IconUserHeart, IconUsers,
} from '@tabler/icons-react';

interface PlaceKind {
  label: string;
  /** As the name of a group of them. */
  plural: string;
  icon: Icon;
  /** On the map and in the time bars. */
  colour: string;
  /** A Mantine colour, for badges and buttons. */
  color: string;
  /** How large its circle starts, in metres. */
  size?: number;
}
export const PLACE_KIND: Record<string, PlaceKind> = {
  home: { label: 'Home', plural: 'Home', icon: IconHome, colour: '#7c86ff', color: 'blue' },
  family: { label: 'Family', plural: 'Family', icon: IconUsers, colour: '#ff8fc7', color: 'pink' },
  friend: { label: 'Friend', plural: 'Friends', icon: IconUserHeart, colour: '#4fd0e6', color: 'teal' },
  work: { label: 'Work', plural: 'Work', icon: IconBriefcase, colour: '#c9a27a', color: 'indigo', size: 100 },
  campus: { label: 'Campus', plural: 'Campus', icon: IconSchool, colour: '#b795ff', color: 'violet', size: 300 },
  cafe: { label: 'Cafe', plural: 'Cafes', icon: IconCoffee, colour: '#d9a066', color: 'yellow' },
  restaurant: { label: 'Restaurant', plural: 'Restaurants', icon: IconToolsKitchen2, colour: '#ff7f6b', color: 'red' },
  bar: { label: 'Bar', plural: 'Bars', icon: IconBeer, colour: '#e58bff', color: 'grape' },
  store: { label: 'Store', plural: 'Stores', icon: IconBuildingStore, colour: '#ff9f5a', color: 'orange' },
  fuel: { label: 'Gas station', plural: 'Gas stations', icon: IconGasStation, colour: '#c7d36f', color: 'lime' },
  gym: { label: 'Gym or sports', plural: 'Gym and sports', icon: IconBarbell, colour: '#57e0c0', color: 'teal', size: 100 },
  park: { label: 'Park or nature', plural: 'Parks and nature', icon: IconTrees, colour: '#7fdc8a', color: 'green', size: 200 },
  leisure: { label: 'Leisure', plural: 'Leisure', icon: IconTicket, colour: '#f2a0e0', color: 'grape', size: 100 },
  worship: { label: 'Temple or church', plural: 'Temples and churches', icon: IconBuildingChurch, colour: '#e8c48a', color: 'yellow', size: 100 },
  health: { label: 'Health', plural: 'Health', icon: IconHeartbeat, colour: '#ff9aa8', color: 'red', size: 100 },
  hotel: { label: 'Hotel', plural: 'Hotels', icon: IconBed, colour: '#8fb0ff', color: 'indigo' },
  transit: { label: 'Transit', plural: 'Transit', icon: IconBus, colour: '#6fb7ff', color: 'cyan', size: 150 },
  other: { label: 'Other', plural: 'Other', icon: IconMapPin, colour: '#a9b4d0', color: 'gray', size: 100 },
};
export const PLACE_KINDS = Object.keys(PLACE_KIND);
export const kindOf = (kind: string | null | undefined) => PLACE_KIND[kind ?? ''] ?? PLACE_KIND.other;
