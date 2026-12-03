import { Spotlight, SpotlightActionData, SpotlightActionGroupData } from '@mantine/spotlight';
import { useQuery } from '@tanstack/react-query';
import { IconBook2, IconCalendarDue, IconDeviceDesktop, IconFolder, IconPlus, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { NAV } from './nav';
import { machinePath, useMachines } from './machines';

interface Named { slug: string; title: string; status: string }

// Cmd/Ctrl+K: pages, projects and papers. The lists load the first time it opens (same cache as their pages).
export function Search() {
  const navigate = useNavigate();
  const [used, setUsed] = useState(false);
  const projects = useQuery({ queryKey: ['projects', 'list'], queryFn: () => api<{ projects: Named[] }>('/projects?limit=200'), enabled: used });
  const papers = useQuery({ queryKey: ['papers', 'list'], queryFn: () => api<{ papers: Named[] }>('/papers?limit=200'), enabled: used });

  const deadlines = useQuery({ queryKey: ['deadlines', 'list', 'active'], queryFn: () => api<{ deadlines: { id: number; title: string; due_date: string }[] }>('/deadlines?status=active&limit=200'), enabled: used });

  const trips = useQuery({ queryKey: ['trips', 'list'], queryFn: () => api<{ trips: { id: number; title: string; start_date?: string | null }[] }>('/trips?limit=200'), enabled: used });

  const notes = useQuery({ queryKey: ['notes', 'search'], queryFn: () => api<{ notes: { id: number; title: string; kind: string }[] }>('/notes?limit=200'), enabled: used });

  const machines = useMachines(used);

  const records = (base: string, list: Named[] | undefined, Icon: typeof IconFolder): SpotlightActionData[] =>
    (list ?? []).map((r) => ({
      id: `${base}-${r.slug}`,
      label: r.title,
      description: r.status,
      leftSection: <Icon size={18} />,
      onClick: () => navigate(`/${base}/${encodeURIComponent(r.slug)}`),
    }));

  const actions: SpotlightActionGroupData[] = [
    { group: 'Pages', actions: NAV.map((n) => ({ id: n.to, label: n.label, leftSection: <n.icon size={18} />, onClick: () => navigate(n.to) })) },
    { group: 'Projects', actions: records('projects', projects.data?.projects, IconFolder) },
    { group: 'Papers', actions: records('papers', papers.data?.papers, IconBook2) },
    { group: 'Machines', actions: (machines.data?.machines ?? []).map((m, _, all) => ({ id: `machine-${m.id}`, label: m.name, description: m.role ?? m.kind, keywords: m.aliases, leftSection: <IconDeviceDesktop size={18} />, onClick: () => navigate(machinePath(m, all)) })) },
    { group: 'Deadlines', actions: (deadlines.data?.deadlines ?? []).map((d) => ({ id: `deadline-${d.id}`, label: d.title, description: `due ${d.due_date}`, leftSection: <IconCalendarDue size={18} />, onClick: () => navigate(`/deadlines?id=${d.id}`) })) },
    { group: 'Trips', actions: (trips.data?.trips ?? []).map((t) => ({ id: `trip-${t.id}`, label: t.title, description: t.start_date ?? '', onClick: () => navigate(`/trips?id=${t.id}`) })) },
    { group: 'Notes', actions: (notes.data?.notes ?? []).map((n) => ({ id: `note-${n.id}`, label: n.title, description: n.kind, onClick: () => navigate(`/notes/${n.id}`) })) },
    { group: 'Add', actions: [['/flights', 'Add flight'], ['/trips', 'New trip'], ['/deadlines', 'Add deadline'], ['/preferences', 'Add preference'], ['/keys?new=1', 'Create key'], ['/places', 'New place'], ['/lifelog', 'New episode'], ['/notes/new', 'New note'], ['/entities', 'New entity']].map(([to, label]) => ({ id: `new-${to}`, label, leftSection: <IconPlus size={18} />, onClick: () => navigate(`${to}?new=1`) })) },
  ];

  return (
    <Spotlight
      actions={actions}
      shortcut={['mod + K']}
      onSpotlightOpen={() => setUsed(true)}
      limit={12}
      scrollable
      maxHeight={420}
      nothingFound={projects.isFetching || papers.isFetching ? 'Loading…' : 'Nothing found'}
      highlightQuery
      searchProps={{ leftSection: <IconSearch size={18} />, placeholder: 'Search pages, projects, papers, deadlines…' }}
    />
  );
}
