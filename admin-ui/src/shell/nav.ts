import { IconDeviceDesktop, IconTopologyStar3, IconUsers, IconActivity, IconAdjustments, IconBook2, IconCalendarDue, IconLuggage, IconPlane, IconMapPin, IconListDetails, IconNotebook, IconNotes, IconFolders, IconLayoutDashboard, IconSettings } from '@tabler/icons-react';

export const NAV_GROUPS = [
  {
    label: 'Dashboard',
    items: [
      { to: '/overview', label: 'Overview', icon: IconLayoutDashboard },
      { to: '/activity', label: 'Activity', icon: IconActivity },
    ],
  },
  {
    label: 'Work',
    items: [
      { to: '/projects', label: 'Projects', icon: IconFolders },
      { to: '/papers', label: 'Papers', icon: IconBook2 },
      { to: '/machines', label: 'Machines', icon: IconDeviceDesktop },
    ],
  },
  {
    label: 'Life',
    items: [
      { to: '/deadlines', label: 'Deadlines', icon: IconCalendarDue },
      { to: '/flights', label: 'Flights', icon: IconPlane },
      { to: '/trips', label: 'Trips', icon: IconLuggage },
      { to: '/preferences', label: 'Preferences', icon: IconAdjustments },
      { to: '/places', label: 'Places', icon: IconMapPin },
      { to: '/lifelog', label: 'Lifelog', icon: IconListDetails },
      { to: '/digests', label: 'Digests', icon: IconNotebook },
    ],
  },
  { label: 'Knowledge', items: [{ to: '/notes', label: 'Notes', icon: IconNotes }, { to: '/entities', label: 'Entities', icon: IconUsers }, { to: '/graph', label: 'Graph', icon: IconTopologyStar3 }] },
  { label: 'System', items: [{ to: '/settings', label: 'Settings', icon: IconSettings }] },
];

export const NAV = NAV_GROUPS.flatMap((g) => g.items);
