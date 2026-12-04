import { Alert, Anchor, Badge, Button, Card, Drawer, Group, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconLuggage, IconPlus } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, useAct, HistoryCompare } from '../components/records';
import { guard } from '../components/dirty';
import { EmptyState, PageHeader } from '../components/ui';
import { Flight, flightName } from './Flights';

interface Trip {
  id: number; title: string; destination?: string | null; kind: string; phase: string; start_date?: string | null; end_date?: string | null; notes?: string | null;
  flight_count?: number; item_count?: number; route?: string[]; days_to_start?: number | null; days_left?: number | null; rev?: number; history?: Revision[];
}
interface Item { id: number; kind: string; title: string; start_date?: string | null; end_date?: string | null; place?: string | null; notes?: string | null; reference?: string | null }
interface Suggestion { key: string; title: string; start_date: string; end_date: string; flight_count: number; route: string[] | string }

const KINDS: [string, string][] = [['leisure', 'Leisure'], ['conference', 'Conference'], ['research', 'Research'], ['family', 'Family'], ['work', 'Work'], ['other', 'Other']];
const ITEM_KINDS: [string, string][] = [['stay', 'Stay'], ['ground', 'Ground travel'], ['activity', 'Activity'], ['booking', 'Booking'], ['other', 'Other']];
const DATES: Field[] = [{ name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' }];
const FIELDS: Field[] = [{ name: 'title', label: 'Title', required: true, wide: true }, { name: 'destination', label: 'Destination' },
  { name: 'kind', label: 'Kind', type: 'select', options: KINDS }, ...DATES, { name: 'notes', label: 'Notes', type: 'textarea' }];
const ITEM_FIELDS: Field[] = [{ name: 'kind', label: 'Kind', type: 'select', options: ITEM_KINDS }, { name: 'title', label: 'Title', required: true }, ...DATES,
  { name: 'place', label: 'Place' }, { name: 'reference', label: 'Reference', type: 'password' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
const TABS = [['upcoming', 'Upcoming'], ['past', 'Past'], ['cancelled', 'Cancelled']];
const post = (body?: object) => ({ method: 'POST', body: body ? JSON.stringify(body) : undefined });
const dates = (t: { start_date?: string | null; end_date?: string | null }) => (t.start_date ? `${t.start_date}${t.end_date && t.end_date !== t.start_date ? ` to ${t.end_date}` : ''}` : 'No dates yet');

function Suggestions({ setAsk }: { setAsk: (a: Ask) => void }) {
  const q = useQuery({ queryKey: ['trips', 'suggestions'], queryFn: () => api<{ suggestions: Suggestion[]; dismissed: number; needs_home_airport?: boolean; home_airport?: string }>('/trips/suggestions') });
  const act = useAct('trips');
  const [titles, setTitles] = useState<Record<string, string>>({});
  const d = q.data;
  if (!d || (!d.suggestions.length && !d.dismissed)) return null;
  return (
    <Card withBorder>
      <Group justify="space-between" mb="sm">
        <Title order={4}>Suggested trips, {d.suggestions.length}</Title>
        {d.dismissed > 0 && <Button size="xs" variant="subtle" onClick={() => act(() => api('/trips/suggestions/restore-dismissed', post()), 'Brought back')}>Bring back {d.dismissed} dismissed</Button>}
      </Group>
      <Stack gap="sm">
        {d.suggestions.map((s) => (
          <Group key={s.key} justify="space-between">
            <TextInput style={{ flex: 1 }} aria-label={`Trip name for ${s.title}`} maxLength={120} value={titles[s.key] ?? s.title} onChange={(e) => { const v = e.currentTarget.value; setTitles((o) => ({ ...o, [s.key]: v })); }} />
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
    <Stack>
      <RecordForm key={trip.rev} fields={FIELDS} initial={valuesOf(FIELDS, trip)} submit="Save" onSave={(c) => act(() => api(base, { method: 'PATCH', body: JSON.stringify(c) }), 'Trip saved')} />
      <Button variant="default" onClick={() => act(() => api(base, { method: 'PATCH', body: JSON.stringify({ status_override: trip.phase === 'cancelled' ? null : 'cancelled' }) }), 'Trip saved')}>
        {trip.phase === 'cancelled' ? 'Restore trip (not cancelled)' : 'Mark cancelled'}
      </Button>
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
        <Group key={i.id} justify="space-between">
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
      <Linked domain="trips" id={trip.id} />
      <HistoryCompare path={base} current={trip} history={trip.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'The trip goes back to how it was then, as a new revision.', confirm: 'Restore', run: () => act(() => api(`${base}/restore`, post({ rev })), 'Restored') })} />
      <Button color="red" variant="subtle" onClick={() => onDelete(mine.length)}>Delete permanently</Button>
    </Stack>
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
  return (
    <Stack>
      <PageHeader title="Trips" description="Journeys with their flights and itinerary." actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New trip</Button>} />
      <Group justify="space-between">
        <SegmentedControl value={tab} onChange={(v) => set({ tab: v === 'upcoming' ? '' : v })} data={TABS.map(([value, label]) => ({ value, label }))} />
        <TextInput placeholder="Search" aria-label="Search trips" value={get('q')} onChange={(e) => set({ q: e.currentTarget.value })} />
      </Group>
      {tab === 'upcoming' && <Suggestions setAsk={setAsk} />}
      {list.error ? <Alert color="red">{(list.error as Error).message}</Alert> : !list.data ? <Skeleton h={200} /> : !shown.length ? <EmptyState icon={IconLuggage}>No trips here.</EmptyState> : (
        <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }}>
          {shown.map((x) => (
            <Card key={x.id} withBorder style={{ cursor: 'pointer' }} tabIndex={0} onClick={() => set({ id: String(x.id), new: '' })} onKeyDown={(e) => { if (e.key === 'Enter') set({ id: String(x.id), new: '' }); }}>
              <Group justify="space-between" wrap="nowrap"><Text fw={600}>{x.title}</Text><Badge variant="light">{x.phase}</Badge></Group>
              <Text size="sm" c="dimmed">{[x.destination, x.kind].filter(Boolean).join(' · ')}</Text>
              <Text size="sm">{dates(x)}{x.phase === 'upcoming' && x.days_to_start != null ? ` · in ${x.days_to_start} days` : ''}</Text>
              <Text size="sm" c="dimmed">{x.flight_count ? `${x.flight_count} flights: ${(x.route ?? []).join(' → ')}` : 'No flights'}{x.item_count ? ` · ${x.item_count} items` : ''}</Text>
            </Card>
          ))}
        </SimpleGrid>
      )}
      <Drawer opened={adding || !!openId} onClose={() => guard(close)} position="right" size="lg" title={adding ? 'New trip' : t?.title ?? 'Trip'}>
        {adding ? (
          <RecordForm key="new" fields={FIELDS} initial={{ kind: 'leisure' }} submit="Create trip" onSave={(c) => act(async () => { await api('/trips', post({ kind: 'leisure', ...c })); close(); }, 'Trip created')} />
        ) : item.error ? <Alert color="red">{(item.error as Error).message}</Alert> : !t ? <Skeleton h={300} /> : (
          <TripDetail key={t.id} trip={t} setAsk={setAsk} onDelete={(n) => setDoomed({ path: `/trips/${t.id}`, title: `Delete ${t.title}?`, goes: ['This trip, its itinerary and history'], stays: n ? [`Its ${n} flights stay, on no trip`] : undefined, extra: { unassign: true }, after: close })} />
        )}
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="trips" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
