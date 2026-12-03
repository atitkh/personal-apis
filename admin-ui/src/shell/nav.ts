import { IconActivity, IconBook2, IconFolders, IconLayoutDashboard, IconSettings } from '@tabler/icons-react';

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
    ],
  },
  { label: 'System', items: [{ to: '/settings', label: 'Settings', icon: IconSettings }] },
];

export const NAV = NAV_GROUPS.flatMap((g) => g.items);
