import { UnstyledButton } from '@mantine/core';
import { IconCalendarDue, IconFolders, IconLayoutDashboard, IconMenu2, IconNotes } from '@tabler/icons-react';
import { Link, useLocation } from 'react-router-dom';
import { DotBadge, useBadges } from './badges';

const TABS = [
  { to: '/overview', label: 'Overview', icon: IconLayoutDashboard },
  { to: '/projects', label: 'Projects', icon: IconFolders },
  { to: '/deadlines', label: 'Deadlines', icon: IconCalendarDue },
  { to: '/notes', label: 'Notes', icon: IconNotes },
];

// Bottom navigation on phones; "More" opens the full drawer.
export function TabBar({ onMore }: { onMore: () => void }) {
  const { pathname } = useLocation();
  const badges = useBadges();
  // "More" gets a dot when something outside the tabs needs attention.
  const other = Object.entries(badges).filter(([to]) => !TABS.some((t) => t.to === to)).map(([, b]) => b);
  const more = other.length ? { count: other.reduce((n, b) => n + b.count, 0), urgent: other.some((b) => b.urgent) } : undefined;
  return (
    <nav className="tab-bar" aria-label="Main">
      {TABS.map((t) => {
        const on = pathname.startsWith(t.to);
        return <UnstyledButton key={t.to} component={Link} to={t.to} className="tab" data-active={on || undefined} aria-current={on ? 'page' : undefined}><DotBadge badge={badges[t.to]}><t.icon size={20} stroke={1.7} /></DotBadge>{t.label}</UnstyledButton>;
      })}
      <UnstyledButton className="tab" onClick={onMore}><DotBadge badge={more}><IconMenu2 size={20} stroke={1.7} /></DotBadge>More</UnstyledButton>
    </nav>
  );
}
