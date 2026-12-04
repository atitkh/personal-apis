import { UnstyledButton } from '@mantine/core';
import { IconCalendarDue, IconFolders, IconLayoutDashboard, IconMenu2, IconNotes } from '@tabler/icons-react';
import { Link, useLocation } from 'react-router-dom';

const TABS = [
  { to: '/overview', label: 'Overview', icon: IconLayoutDashboard },
  { to: '/projects', label: 'Projects', icon: IconFolders },
  { to: '/deadlines', label: 'Deadlines', icon: IconCalendarDue },
  { to: '/notes', label: 'Notes', icon: IconNotes },
];

// Bottom navigation on phones; "More" opens the full drawer.
export function TabBar({ onMore }: { onMore: () => void }) {
  const { pathname } = useLocation();
  return (
    <nav className="tab-bar" aria-label="Main">
      {TABS.map((t) => {
        const on = pathname.startsWith(t.to);
        return <UnstyledButton key={t.to} component={Link} to={t.to} className="tab" data-active={on || undefined} aria-current={on ? 'page' : undefined}><t.icon size={20} stroke={1.7} />{t.label}</UnstyledButton>;
      })}
      <UnstyledButton className="tab" onClick={onMore}><IconMenu2 size={20} stroke={1.7} />More</UnstyledButton>
    </nav>
  );
}
