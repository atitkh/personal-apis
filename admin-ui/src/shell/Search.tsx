import { openQuickAdd } from './quickAddEvent';
import { Spotlight, SpotlightActionData, SpotlightActionGroupData } from '@mantine/spotlight';
import { useQuery } from '@tanstack/react-query';
import { IconCar, IconBook2, IconFlag, IconKey, IconLogout, IconMapPin, IconHanger, IconPlane, IconSettings, IconSun, IconUsers, IconWorldSearch, IconCalendarDue, IconDeviceDesktop, IconFolder, IconPlus, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { useMantineColorScheme, useComputedColorScheme } from '@mantine/core';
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
  const flights = useQuery({ queryKey: ['flights', 'list'], queryFn: () => api<{ flights: { id: number; origin_iata: string; dest_iata: string; flight_number?: string | null; airline_iata?: string | null; dep_local_date: string }[]; total: number }>('/flights?limit=500'), enabled: used });
  const wardrobe = useQuery({ queryKey: ['palette', 'wardrobe'], queryFn: () => api<{ items: { id: number; name: string; category: string | null }[] }>('/wardrobe/items?limit=200'), enabled: used });
  const cars = useQuery({ queryKey: ['palette', 'vehicles'], queryFn: () => api<{ vehicles: { id: number; name: string; make: string | null; model: string | null }[] }>('/vehicles'), enabled: used });
  const places = useQuery({ queryKey: ['palette', 'places'], queryFn: () => api<{ places: { id: number; label: string; kind: string }[] }>('/places?limit=200'), enabled: used });
  const entities = useQuery({ queryKey: ['entities', 'list'], queryFn: () => api<{ entities: { id: number; kind: string; name: string; aliases: string[] }[] }>('/entities?limit=200'), enabled: used });
  const prefs = useQuery({ queryKey: ['preferences', 'live'], queryFn: () => api<{ preferences: { id: number; area: string; key: string; value: string }[] }>('/preferences?limit=200'), enabled: used });
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api<{ keys: { id: number; name: string; revoked?: boolean }[] }>('/keys'), enabled: used });
  const [query, setQuery] = useState('');
  const { setColorScheme } = useMantineColorScheme();
  const scheme = useComputedColorScheme('dark');
  const q = query.trim();

  const records = (base: string, list: Named[] | undefined, Icon: typeof IconFolder): SpotlightActionData[] =>
    (list ?? []).map((r) => ({
      id: `${base}-${r.slug}`,
      label: r.title,
      description: r.status,
      leftSection: <Icon size={18} />,
      onClick: () => navigate(`/${base}/${encodeURIComponent(r.slug)}`),
    }));

  const signOut = async () => { await api('/logout', { method: 'POST' }); window.location.reload(); };
  const actions: SpotlightActionGroupData[] = [
    { group: 'Search', actions: [
      ...(q ? [{ id: 'hub-search', label: `Search every domain for "${q}"`, keywords: [q], leftSection: <IconWorldSearch size={18} />, onClick: () => navigate(`/search?q=${encodeURIComponent(q)}`) }] : []),
      ...(/^\d{4}-\d\d-\d\d$/.test(q) ? [{ id: 'digest-date', label: `Open digest for ${q}`, keywords: [q], leftSection: <IconSearch size={18} />, onClick: () => navigate(`/digests?kind=daily&period=${q}`) }] : []),
    ] },
    { group: 'Actions', actions: [
      { id: 'act-theme', label: scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', keywords: ['theme', 'dark', 'light', 'colour'], leftSection: <IconSun size={18} />, onClick: () => setColorScheme(scheme === 'dark' ? 'light' : 'dark') },
      { id: 'act-quick-add', label: 'Quick add', description: 'Note, deadline, agent task or preference', keywords: ['new', 'create', 'note', 'deadline', 'task', 'preference'], leftSection: <IconPlus size={18} />, onClick: openQuickAdd },
      { id: 'act-signout', label: 'Sign out', leftSection: <IconLogout size={18} />, onClick: signOut },
      { id: 'act-paper', label: 'New paper', leftSection: <IconPlus size={18} />, onClick: () => navigate('/papers?new=1') },
      { id: 'act-shortcuts', label: 'Keyboard shortcuts', keywords: ['help', '?'], leftSection: <IconSettings size={18} />, onClick: () => navigate('/settings/shortcuts') },
    ] },
    { group: 'Flights', actions: (flights.data?.flights ?? []).map((f) => ({ id: `flight-${f.id}`, label: `${f.origin_iata} → ${f.dest_iata}`, description: `${f.dep_local_date} ${f.airline_iata ?? ''}${f.flight_number ?? ''}`, leftSection: <IconPlane size={18} />, onClick: () => navigate(`/flights?id=${f.id}`) })) },
    { group: 'Vehicles', actions: (cars.data?.vehicles ?? []).map((v) => ({ id: `vehicle-${v.id}`, label: v.name, description: [v.make, v.model].filter(Boolean).join(' '), leftSection: <IconCar size={18} />, onClick: () => navigate(`/vehicles/${v.id}`) })) },
    { group: 'Wardrobe', actions: (wardrobe.data?.items ?? []).map((i) => ({ id: `wardrobe-${i.id}`, label: i.name, description: i.category ?? '', leftSection: <IconHanger size={18} />, onClick: () => navigate(`/wardrobe/${i.id}`) })) },
    { group: 'Places', actions: (places.data?.places ?? []).map((p) => ({ id: `place-${p.id}`, label: p.label, description: p.kind, leftSection: <IconMapPin size={18} />, onClick: () => navigate(`/places?id=${p.id}`) })) },
    { group: 'Entities', actions: (entities.data?.entities ?? []).map((e) => ({ id: `entity-${e.id}`, label: e.name, description: e.kind, keywords: e.aliases, leftSection: <IconUsers size={18} />, onClick: () => navigate(`/entities/${e.id}`) })) },
    { group: 'Preferences', actions: (prefs.data?.preferences ?? []).map((p) => ({ id: `pref-${p.id}`, label: `${p.area}: ${p.key}`, description: p.value, leftSection: <IconFlag size={18} />, onClick: () => navigate(`/preferences?id=${p.id}`) })) },
    { group: 'API keys', actions: (keys.data?.keys ?? []).filter((k) => !k.revoked).map((k) => ({ id: `key-${k.id}`, label: k.name, leftSection: <IconKey size={18} />, onClick: () => navigate('/keys') })) },
    { group: 'Pages', actions: NAV.map((n) => ({ id: n.to, label: n.label, leftSection: <n.icon size={18} />, onClick: () => navigate(n.to) })) },
    { group: 'Projects', actions: records('projects', projects.data?.projects, IconFolder) },
    { group: 'Papers', actions: records('papers', papers.data?.papers, IconBook2) },
    { group: 'Machines', actions: (machines.data?.machines ?? []).map((m, _, all) => ({ id: `machine-${m.id}`, label: m.name, description: m.role ?? m.kind, keywords: m.aliases, leftSection: <IconDeviceDesktop size={18} />, onClick: () => navigate(machinePath(m, all)) })) },
    { group: 'Deadlines', actions: (deadlines.data?.deadlines ?? []).map((d) => ({ id: `deadline-${d.id}`, label: d.title, description: `due ${d.due_date}`, leftSection: <IconCalendarDue size={18} />, onClick: () => navigate(`/deadlines?id=${d.id}`) })) },
    { group: 'Trips', actions: (trips.data?.trips ?? []).map((t) => ({ id: `trip-${t.id}`, label: t.title, description: t.start_date ?? '', onClick: () => navigate(`/trips?id=${t.id}`) })) },
    { group: 'Notes', actions: (notes.data?.notes ?? []).map((n) => ({ id: `note-${n.id}`, label: n.title, description: n.kind, onClick: () => navigate(`/notes/${n.id}`) })) },
    { group: 'Add', actions: [['/flights', 'Add flight'], ['/trips', 'New trip'], ['/deadlines', 'Add deadline'], ['/preferences', 'Add preference'], ['/keys?new=1', 'Create key'], ['/places', 'New place'], ['/lifelog', 'New episode'], ['/notes/new', 'New note'], ['/entities', 'New entity'], ['/wardrobe', 'Add wardrobe item']].map(([to, label]) => ({ id: `new-${to}`, label, leftSection: <IconPlus size={18} />, onClick: () => navigate(`${to}?new=1`) })) },
  ];

  return (
    <Spotlight
      actions={actions}
      shortcut={['mod + K']}
      onSpotlightOpen={() => setUsed(true)}
      onQueryChange={setQuery}
      limit={12}
      scrollable
      maxHeight={420}
      nothingFound={projects.isFetching || papers.isFetching ? 'Loading…' : 'Nothing found'}
      highlightQuery
      searchProps={{ leftSection: <IconSearch size={18} />, placeholder: 'Search pages, projects, papers, deadlines…' }}
    />
  );
}
