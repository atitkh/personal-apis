import { Alert, Anchor, Badge, Box, Button, Card, Group, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconArrowRight, IconCalendarEvent, IconCalendarStats, IconListDetails, IconLuggage, IconPlane, IconPlaneDeparture, IconPlus, IconRoute } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, useAct, HistoryCompare } from '../components/records';
import { DetailModal } from '../components/DetailModal';
import { EmptyState, PageHeader, StatCard } from '../components/ui';
import { Flight, flightName } from './Flights';

interface Trip {
  id: number; title: string; destination?: string | null; kind: string; phase: string; start_date?: string | null; end_date?: string | null; notes?: string | null; timezone?: string | null;
  flight_count?: number; item_count?: number; route?: string[]; days_to_start?: number | null; days_left?: number | null; rev?: number; history?: Revision[];
}
interface Item { id: number; kind: string; title: string; start_date?: string | null; end_date?: string | null; place?: string | null; notes?: string | null; reference?: string | null }
interface Suggestion { key: string; title: string; start_date: string; end_date: string; flight_count: number; route: string[] | string }

const KINDS: [string, string][] = [['leisure', 'Leisure'], ['conference', 'Conference'], ['research', 'Research'], ['family', 'Family'], ['work', 'Work'], ['other', 'Other']];
const ITEM_KINDS: [string, string][] = [['stay', 'Stay'], ['ground', 'Ground travel'], ['activity', 'Activity'], ['booking', 'Booking'], ['other', 'Other']];
const DATES: Field[] = [{ name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' }];
const FIELDS: Field[] = [{ name: 'title', label: 'Title', required: true, wide: true }, { name: 'destination', label: 'Destination' },
  { name: 'kind', label: 'Kind', type: 'select', options: KINDS }, { name: 'timezone', label: 'Time zone', type: 'zone', help: 'Only used when the trip has no flights. With flights, the landings decide.' }, ...DATES, { name: 'notes', label: 'Notes', type: 'textarea' }];
const ITEM_FIELDS: Field[] = [{ name: 'kind', label: 'Kind', type: 'select', options: ITEM_KINDS }, { name: 'title', label: 'Title', required: true }, ...DATES,
  { name: 'place', label: 'Place' }, { name: 'reference', label: 'Reference', type: 'password' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
const TABS = [['upcoming', 'Upcoming'], ['past', 'Past'], ['cancelled', 'Cancelled']];
const post = (body?: object) => ({ method: 'POST', body: body ? JSON.stringify(body) : undefined });
const dates = (t: { start_date?: string | null; end_date?: string | null }) => (t.start_date ? `${t.start_date}${t.end_date && t.end_date !== t.start_date ? ` to ${t.end_date}` : ''}` : 'No dates yet');

const PHASE: Record<string, { color: string; label: string }> = {
  ongoing: { color: 'green', label: 'Ongoing' }, upcoming: { color: 'blue', label: 'Upcoming' }, past: { color: 'gray', label: 'Past' }, cancelled: { color: 'red', label: 'Cancelled' },
};
const phaseOf = (t: Trip) => PHASE[t.phase] ?? PHASE.past;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
// "in 12 days", "3 days left", "starts today" and so on; nothing for a past or cancelled trip.
const countdown = (t: Trip): string => {
  if (t.phase === 'upcoming' && t.days_to_start != null) return t.days_to_start <= 0 ? 'Starts today' : `In ${plural(t.days_to_start, 'day')}`;
  if (t.phase === 'ongoing') return t.days_left != null ? (t.days_left <= 0 ? 'Last day' : `${plural(t.days_left, 'day')} left`) : 'Under way';
  return '';
};
const yearOf = (t: Trip) => (t.start_date ?? '').slice(0, 4) || 'No date';

// The airports of a trip in flight order, as small chips joined by arrows.
function Route({ route, size = 'sm' }: { route?: string[] | string; size?: 'sm' | 'lg' }) {
  const codes = (Array.isArray(route) ? route : String(route ?? '').split(/\s*(?:→|->|,)\s*/)).filter(Boolean);
  if (!codes.length) return null;
  const shown = codes.length > 7 ? [...codes.slice(0, 3), '…', ...codes.slice(-3)] : codes;
  return (
    <Group gap={4} wrap="wrap" align="center">
      {shown.map((c, i) => (
        <Group key={`${c}${i}`} gap={4} wrap="nowrap">
          {i > 0 && <IconArrowRight size={size === 'lg' ? 14 : 12} color="var(--mantine-color-dimmed)" />}
          {c === '…' ? <Text size="xs" c="dimmed">…</Text> : <Badge variant="light" color="gray" size={size === 'lg' ? 'lg' : 'sm'} radius="sm" ff="monospace" fw={700}>{c}</Badge>}
        </Group>
      ))}
    </Group>
  );
}

// The big number on a trip card: days until it starts, days left, or the year it was in.
function Chip({ t }: { t: Trip }) {
  const c = phaseOf(t).color;
  const n = t.phase === 'upcoming' ? t.days_to_start : t.phase === 'ongoing' ? t.days_left : null;
  const big = n != null ? (n <= 0 ? 'Today' : String(n)) : t.phase === 'cancelled' ? '✕' : yearOf(t).slice(2) ? `’${yearOf(t).slice(2)}` : '—';
  const small = n != null && n > 0 ? (t.phase === 'ongoing' ? (n === 1 ? 'day left' : 'days left') : n === 1 ? 'day' : 'days') : '';
  return (
    <Box w={64} h={64} style={{ flex: 'none', borderRadius: 'var(--mantine-radius-md)', background: `var(--mantine-color-${c}-light)`, color: `var(--mantine-color-${c}-light-color)`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
      <Text fw={700} fz={n === 0 || t.phase === 'cancelled' || big.length > 3 ? 18 : 24} lh={1} c="inherit">{big}</Text>
      {small && <Text fz={11} fw={500} c="inherit">{small}</Text>}
    </Box>
  );
}

function TripCard({ t, onOpen }: { t: Trip; onOpen: () => void }) {
  const ph = phaseOf(t);
  return (
    <Card padding="md" className="trip-card" tabIndex={0} style={{ cursor: 'pointer', borderTop: `3px solid var(--mantine-color-${ph.color}-6)`, opacity: t.phase === 'cancelled' ? 0.7 : 1 }}
      onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <Group wrap="nowrap" align="flex-start" gap="md">
        <Chip t={t} />
        <Box style={{ minWidth: 0, flex: 1 }}>
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <Text fw={600} lineClamp={1}>{t.title}</Text>
            <Badge size="xs" variant="light" color={ph.color}>{ph.label}</Badge>
          </Group>
          <Text size="xs" c="dimmed" lineClamp={1}>{[t.destination, KIND[t.kind] ?? t.kind].filter(Boolean).join(' · ')}</Text>
          <Text size="sm" mt={4}>{dates(t)}</Text>
          {countdown(t) && <Text size="xs" fw={600} c={ph.color}>{countdown(t)}</Text>}
        </Box>
      </Group>
      <Box mt="sm" mih={26}>
        {t.flight_count ? <Route route={t.route} /> : <Text size="xs" c="dimmed">No flights yet</Text>}
      </Box>
      <Group gap="md" mt="xs">
        <Group gap={4} wrap="nowrap"><IconPlane size={14} color="var(--mantine-color-dimmed)" /><Text size="xs" c="dimmed">{plural(t.flight_count ?? 0, 'flight')}</Text></Group>
        <Group gap={4} wrap="nowrap"><IconListDetails size={14} color="var(--mantine-color-dimmed)" /><Text size="xs" c="dimmed">{plural(t.item_count ?? 0, 'itinerary item')}</Text></Group>
      </Group>
    </Card>
  );
}

const KIND = Object.fromEntries(KINDS);

function Suggestions({ setAsk }: { setAsk: (a: Ask) => void }) {
  const q = useQuery({ queryKey: ['trips', 'suggestions'], queryFn: () => api<{ suggestions: Suggestion[]; dismissed: number; needs_home_airport?: boolean; home_airport?: string }>('/trips/suggestions') });
  const act = useAct('trips');
  const [titles, setTitles] = useState<Record<string, string>>({});
  const d = q.data;
  if (!d || (!d.suggestions.length && !d.dismissed)) return null;
  return (
    <Card style={{ borderStyle: 'dashed' }}>
      <Group justify="space-between" mb="sm">
        <Box><Title order={4}>Suggested trips, {d.suggestions.length}</Title><Text size="xs" c="dimmed">Found from flights that are on no trip.</Text></Box>
        {d.dismissed > 0 && <Button size="xs" variant="subtle" onClick={() => act(() => api('/trips/suggestions/restore-dismissed', post()), 'Brought back')}>Bring back {d.dismissed} dismissed</Button>}
      </Group>
      <Stack gap="sm">
        {d.suggestions.map((s) => (
          <Group key={s.key} justify="space-between">
            <TextInput style={{ flex: '1 1 220px', minWidth: 200 }} aria-label={`Trip name for ${s.title}`} maxLength={120} value={titles[s.key] ?? s.title} onChange={(e) => { const v = e.currentTarget.value; setTitles((o) => ({ ...o, [s.key]: v })); }} />
            <Text size="sm" c="dimmed">{dates(s)} · {Array.isArray(s.route) ? s.route.join(' → ') : s.route}</Text>
            <Button size="xs" onClick={() => act(() => api('/trips/suggestions/accept', post({ key: s.key, title: titles[s.key]?.trim() || s.title })), 'Trip created')}>Accept</Button>
            <Button size="xs" variant="default" onClick={() => setAsk({ title: `Dismiss ${s.title}?`, body: 'It will not be suggested again unless you bring dismissed ones back.', confirm: 'Dismiss', run: () => act(() => api('/trips/suggestions/dismiss', post({ key: s.key })), 'Dismissed') })}>Dismiss</Button>
          </Group>
        ))}
      </Stack>
    </Card>
  );
}

function TripDetail({ trip, setAsk, onDelete }: { trip: Trip; setAsk: (a: Ask) => void; onDelete: (flights: number) => void }) {
  const act = useAct('trips');
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const flights = useQuery({ queryKey: ['trips', 'flights'], queryFn: () => api<{ flights: Flight[] }>('/flights?limit=500') });
  const items = useQuery({ queryKey: ['trips', 'items', trip.id], queryFn: () => api<{ items: Item[] }>(`/trips/${trip.id}/items`) });
  const all = flights.data?.flights ?? [];
  const mine = all.filter((f) => f.trip_id === trip.id);
  const label = (f: Flight) => `${f.dep_local_date} ${flightName(f)} ${f.origin_iata} → ${f.dest_iata}`;
  const base = `/trips/${trip.id}`;
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
      <Stack gap="md">
        <Group gap="sm" wrap="wrap">
          <Badge size="lg" variant="light" color={phaseOf(trip).color}>{phaseOf(trip).label}</Badge>
          {countdown(trip) && <Text fw={600} c={phaseOf(trip).color}>{countdown(trip)}</Text>}
        </Group>
        <Text size="sm" c="dimmed">{dates(trip)}{trip.destination ? ` · ${trip.destination}` : ''}{trip.kind ? ` · ${KIND[trip.kind] ?? trip.kind}` : ''}</Text>
        <Route route={trip.route} size="lg" />
      <Title order={5}>Flights</Title>
      {mine.map((f) => (
        <Group key={f.id} justify="space-between">
          <Anchor component={Link} to={`/flights?tab=flights&id=${f.id}`} size="sm">{label(f)}</Anchor>
          <Button size="xs" variant="subtle" color="red" onClick={() => act(() => api(`${base}/flights/${f.id}`, { method: 'DELETE' }), 'Flight removed from trip')}>Remove</Button>
        </Group>
      ))}
      <Select searchable placeholder="Add a flight that is on no trip" aria-label="Add flight to trip" value={null} data={all.filter((f) => !f.trip_id).map((f) => ({ value: String(f.id), label: label(f) }))}
        onChange={(v) => { if (v) act(() => api(`${base}/flights`, post({ flight_id: Number(v) })), 'Flight added'); }} />
      <Group justify="space-between"><Title order={5}>Itinerary</Title><Button size="xs" variant="light" onClick={() => setEditing('new')}>Add item</Button></Group>
      {items.error && <Alert color="red">{(items.error as Error).message}</Alert>}
      {(items.data?.items ?? []).map((i) => (
        <Group key={i.id} justify="space-between" align="flex-start" wrap="nowrap">
          <Text size="sm">{i.title} <Text span c="dimmed">· {i.kind} · {dates(i)}{i.place ? ` · ${i.place}` : ''}</Text></Text>
          <Group gap={4}>
            <Button size="xs" variant="subtle" onClick={() => setEditing(i)}>Edit</Button>
            <Button size="xs" variant="subtle" color="red" onClick={() => setAsk({ title: `Remove ${i.title}?`, body: 'The item is removed from this trip.', confirm: 'Remove', danger: true, run: () => act(() => api(`${base}/items/${i.id}`, { method: 'DELETE' }), 'Item removed') })}>Remove</Button>
          </Group>
        </Group>
      ))}
      {editing && (
        <Card withBorder>
          <RecordForm key={editing === 'new' ? 'new' : editing.id} fields={ITEM_FIELDS} initial={editing === 'new' ? { kind: 'stay' } : valuesOf(ITEM_FIELDS, editing)} submit={editing === 'new' ? 'Add item' : 'Save item'}
            onSave={(c) => act(async () => {
              if (editing === 'new') await api(`${base}/items`, post({ kind: 'stay', ...c }));
              else await api(`${base}/items/${editing.id}`, { method: 'PATCH', body: JSON.stringify(c) });
              setEditing(null);
            }, 'Itinerary saved')} />
          <Button variant="subtle" size="xs" onClick={() => setEditing(null)}>Cancel</Button>
        </Card>
      )}
      </Stack>
      <Stack gap="md">
        <Title order={5}>Details</Title>
      <RecordForm key={trip.rev} fields={FIELDS} initial={valuesOf(FIELDS, trip)} submit="Save" onSave={(c) => act(() => api(base, { method: 'PATCH', body: JSON.stringify(c) }), 'Trip saved')} />
      <Button variant="default" onClick={() => act(() => api(base, { method: 'PATCH', body: JSON.stringify({ status_override: trip.phase === 'cancelled' ? null : 'cancelled' }) }), 'Trip saved')}>
        {trip.phase === 'cancelled' ? 'Restore trip (not cancelled)' : 'Mark cancelled'}
      </Button>
      <Linked domain="trips" id={trip.id} />
      <HistoryCompare path={base} current={trip} history={trip.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'The trip goes back to how it was then, as a new revision.', confirm: 'Restore', run: () => act(() => api(`${base}/restore`, post({ rev })), 'Restored') })} />
      <Button color="red" variant="subtle" onClick={() => onDelete(mine.length)}>Delete permanently</Button>
      </Stack>
    </SimpleGrid>
  );
}

export function Trips() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const tab = get('tab') === 'past' || get('tab') === 'cancelled' ? get('tab') : 'upcoming';
  const openId = /^\d+$/.test(get('id')) ? get('id') : '';
  const adding = get('new') === '1';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('trips');
  const list = useQuery({ queryKey: ['trips', 'list'], queryFn: () => api<{ trips: Trip[] }>('/trips?limit=200') });
  const item = useQuery({ queryKey: ['trips', 'item', openId], queryFn: () => api<Trip>(`/trips/${openId}`), enabled: !!openId });
  const inTab = (t: Trip) => (tab === 'upcoming' ? t.phase === 'upcoming' || t.phase === 'ongoing' : t.phase === tab);
  const needle = get('q').toLowerCase();
  const shown = (list.data?.trips ?? []).filter((t) => inTab(t) && (!needle || [t.title, t.destination].some((v) => v?.toLowerCase().includes(needle))));
  const close = () => set({ id: '', new: '' });
  const t = item.data;
  const all = list.data?.trips ?? [];
  const live = all.filter((x) => x.phase !== 'cancelled');
  const year = String(new Date().getFullYear());
  const upcoming = all.filter((x) => x.phase === 'upcoming');
  const next = [...upcoming].sort((a, b) => (a.days_to_start ?? 1e9) - (b.days_to_start ?? 1e9))[0];
  const order = (a: Trip, b: Trip) => (a.start_date ?? '').localeCompare(b.start_date ?? '');
  const groups: [string, Trip[]][] = tab === 'upcoming'
    ? ([['Under way', shown.filter((x) => x.phase === 'ongoing').sort(order)], ['Coming up', shown.filter((x) => x.phase === 'upcoming').sort(order)]] as [string, Trip[]][]).filter(([, r]) => r.length)
    : [...new Set(shown.map(yearOf))].sort().reverse().map((y) => [y, shown.filter((x) => yearOf(x) === y).sort((a, b) => order(b, a))] as [string, Trip[]]);
  return (
    <Stack gap="md">
      <PageHeader title="Trips" description="Journeys with their flights and itinerary." actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New trip</Button>} />
      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="sm">
        <StatCard label="Next trip" value={next ? (next.days_to_start != null && next.days_to_start > 0 ? `${next.days_to_start} d` : 'Today') : '—'} detail={next ? next.title : 'Nothing planned'} icon={IconPlaneDeparture} color="blue" onClick={next ? () => set({ id: String(next.id), new: '' }) : undefined} />
        <StatCard label="Upcoming" value={upcoming.length} detail="trips ahead" icon={IconCalendarEvent} color="teal" onClick={() => set({ tab: '' })} active={tab === 'upcoming'} />
        <StatCard label="Under way" value={all.filter((x) => x.phase === 'ongoing').length} detail="right now" icon={IconRoute} color="green" />
        <StatCard label={`Trips in ${year}`} value={live.filter((x) => yearOf(x) === year).length} detail={`${live.filter((x) => yearOf(x) === year).reduce((n, x) => n + (x.flight_count ?? 0), 0)} flights`} icon={IconCalendarStats} color="grape" />
      </SimpleGrid>
      <Group justify="space-between">
        <SegmentedControl value={tab} onChange={(v) => set({ tab: v === 'upcoming' ? '' : v })} data={TABS.map(([value, label]) => ({ value, label }))} />
        <TextInput placeholder="Search" aria-label="Search trips" value={get('q')} onChange={(e) => set({ q: e.currentTarget.value })} />
      </Group>
      {tab === 'upcoming' && <Suggestions setAsk={setAsk} />}
      {list.error ? <Alert color="red">{(list.error as Error).message}</Alert> : !list.data ? <Skeleton h={200} /> : !shown.length ? <Card><EmptyState icon={IconLuggage}>No trips here.</EmptyState></Card> : (
        <Stack gap="lg">
          {groups.map(([title, rows]) => (
            <Stack key={title} gap="xs">
              <Group gap={8}>
                <Text fw={600}>{title}</Text>
                <Badge variant="light" color="gray" circle={rows.length < 10}>{rows.length}</Badge>
              </Group>
              <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="md">
                {rows.map((x) => <TripCard key={x.id} t={x} onOpen={() => set({ id: String(x.id), new: '' })} />)}
              </SimpleGrid>
            </Stack>
          ))}
        </Stack>
      )}
      {adding && (
        <DetailModal onClose={close} title="New trip" size="min(560px, 94vw)">
          <RecordForm key="new" fields={FIELDS} initial={{ kind: 'leisure' }} submit="Create trip" onSave={(c) => act(async () => { await api('/trips', post({ kind: 'leisure', ...c })); close(); }, 'Trip created')} />
        </DetailModal>
      )}
      {!adding && !!openId && (
        <DetailModal onClose={close} title={t?.title ?? 'Trip'} size="min(1040px, 94vw)">
          {item.error ? <Alert color="red">{(item.error as Error).message}</Alert> : !t ? <Skeleton h={300} /> : (
            <TripDetail key={t.id} trip={t} setAsk={setAsk} onDelete={(n) => setDoomed({ path: `/trips/${t.id}`, title: `Delete ${t.title}?`, goes: ['This trip, its itinerary and history'], stays: n ? [`Its ${n} flights stay, on no trip`] : undefined, extra: { unassign: true }, after: close })} />
          )}
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="trips" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
