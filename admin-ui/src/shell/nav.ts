import { IconListCheck, IconDeviceDesktop, IconTopologyStar3, IconUsers, IconActivity, IconChartBar, IconBriefcase, IconKey, IconPhoto, IconPlugConnected, IconRobot, IconAdjustments, IconBook2, IconCalendarDue, IconHanger, IconHeartbeat, IconCar, IconLuggage, IconPlane, IconMap2, IconMapPin, IconListDetails, IconNotebook, IconNotes, IconFolders, IconLayoutDashboard, IconSettings } from '@tabler/icons-react';

export const NAV_GROUPS = [
  {
    label: 'Dashboard',
    items: [
      { to: '/overview', label: 'Overview', icon: IconLayoutDashboard },
      { to: '/stats', label: 'Stats', icon: IconChartBar },
      { to: '/activity', label: 'Activity', icon: IconActivity },
    ],
  },
  {
    label: 'Work',
    items: [
      { to: '/projects', label: 'Projects', icon: IconFolders },
      { to: '/papers', label: 'Papers', icon: IconBook2 },
      { to: '/agent-tasks', label: 'Agent tasks', icon: IconListCheck },
      { to: '/machines', label: 'Machines', icon: IconDeviceDesktop },
      { to: '/portfolio', label: 'Portfolio', icon: IconBriefcase },
    ],
  },
  {
    label: 'Life',
    items: [
      { to: '/deadlines', label: 'Deadlines', icon: IconCalendarDue },
      { to: '/flights', label: 'Flights', icon: IconPlane },
      { to: '/trips', label: 'Trips', icon: IconLuggage },
      { to: '/wardrobe', label: 'Wardrobe', icon: IconHanger },
      { to: '/vehicles', label: 'Vehicles', icon: IconCar },
      { to: '/preferences', label: 'Preferences', icon: IconAdjustments },
      { to: '/whereabouts', label: 'Map', icon: IconMap2 },
      { to: '/places', label: 'Places', icon: IconMapPin },
      { to: '/health', label: 'Health', icon: IconHeartbeat },
      { to: '/lifelog', label: 'Lifelog', icon: IconListDetails },
      { to: '/digests', label: 'Digests', icon: IconNotebook },
    ],
  },
  { label: 'Knowledge', items: [{ to: '/notes', label: 'Notes', icon: IconNotes }, { to: '/entities', label: 'Entities', icon: IconUsers }, { to: '/graph', label: 'Graph', icon: IconTopologyStar3 }] },
  { label: 'System', items: [{ to: '/assets', label: 'Assets', icon: IconPhoto }, { to: '/agents', label: 'Agents', icon: IconRobot }, { to: '/keys', label: 'API keys', icon: IconKey }, { to: '/apps', label: 'Apps', icon: IconPlugConnected }, { to: '/connections', label: 'Connections', icon: IconPlugConnected }, { to: '/settings', label: 'Settings', icon: IconSettings }] },
];

export const NAV = NAV_GROUPS.flatMap((g) => g.items);
