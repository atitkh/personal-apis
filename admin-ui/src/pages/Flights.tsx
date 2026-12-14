import { Alert, Badge, Box, Button, Card, Group, Progress, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconClockHour4, IconPlane, IconPlaneDeparture, IconPlus, IconRoute, IconSearch, IconTable, IconTicket, IconWorld } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { lazy, ReactNode, Suspense, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api, ApiError } from '../api';
import { AirportInput } from '../components/fields';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, useAct, HistoryCompare } from '../components/records';
import type { MapView } from './FlightMap';
import { DetailModal } from '../components/DetailModal';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';

export interface Flight {
  id: number; airline_iata?: string | null; airline_name?: string | null; flight_number?: string | null; origin_iata: string; dest_iata: string;
  dep_local?: string | null; arr_local?: string | null; dep_local_date: string; status: string; status_override?: string | null; distance_km?: number | null;
  aircraft_type?: string | null; trip_id?: number | null; history?: Revision[]; rev?: number;
}
interface Candidate extends Flight { label: string }
interface Top { iata?: string; name?: string | null; city?: string | null; route?: string; type?: string; flights?: number; visits?: number }
const FlightMap = lazy(() => import('./FlightMap'));
interface Stats {
  map?: { airports: { iata: string; city?: string | null; lat: number; lon: number; visits: number }[]; routes: { a: string; b: string; flights: number }[] };
  flights: number; upcoming: number; distance_km: number; hours: number; airports: number; countries: number; airlines: number; country_list: string[];
  per_year: { year: string; flights: number }[]; top_routes: Top[]; top_airports: Top[]; top_airlines: Top[]; top_aircraft: Top[];
  delays?: { measured: number; of: number; on_time_rate: number | null; avg_delay_min: number | null; late_count: number };
}

export const flightName = (f: Flight) => `${f.airline_iata ?? ''}${f.flight_number ?? ''}` || 'Flight';
const post = (body?: object) => ({ method: 'POST', body: body ? JSON.stringify(body) : undefined });
const num = (n: number) => Math.round(n).toLocaleString();

const FIELDS: Field[] = [
  { name: 'origin_iata', label: 'From', type: 'airport', help: 'Airport code or city', required: true }, { name: 'dest_iata', label: 'To', type: 'airport', help: 'Airport code or city', required: true },
  { name: 'airline_iata', label: 'Airline code' }, { name: 'airline_name', label: 'Airline name' }, { name: 'flight_number', label: 'Flight number' },
  { name: 'aircraft_type', label: 'Aircraft' },
  { name: 'sched_dep', label: 'Scheduled departure', type: 'datetime-local', help: 'Local time', required: true },
  { name: 'sched_arr', label: 'Scheduled arrival', type: 'datetime-local', help: 'Local time' },
  { name: 'actual_dep', label: 'Actual departure', type: 'datetime-local' }, { name: 'actual_arr', label: 'Actual arrival', type: 'datetime-local' },
  { name: 'est_dep', label: 'Estimated departure', type: 'datetime-local', help: 'Local time' }, { name: 'est_arr', label: 'Estimated arrival', type: 'datetime-local', help: 'Local time' },
  { name: 'dep_terminal', label: 'Departure terminal' }, { name: 'dep_gate', label: 'Departure gate' },
  { name: 'arr_terminal', label: 'Arrival terminal' }, { name: 'arr_gate', label: 'Arrival gate' }, { name: 'baggage_belt', label: 'Baggage belt' },
  { name: 'aircraft_reg', label: 'Registration' }, { name: 'seat', label: 'Seat' }, { name: 'cabin', label: 'Cabin' },
  { name: 'booking_ref', label: 'Booking reference', type: 'password' },
  { name: 'status', label: 'Status', type: 'select', options: [['auto', 'Automatic'], ['scheduled', 'Scheduled'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];
// Actual and estimated times arrive in UTC; show them as the airport clock reads, which is how the server reads them back.
const localTime = (iso: unknown, tz: unknown) => (iso ? new Date(String(iso)).toLocaleString('sv-SE', { timeZone: String(tz || 'UTC') }).replace(' ', 'T') : '');
// The server's names differ from the form's for local times and the status override.
const formValues = (f: Partial<Flight> & Record<string, unknown>) => valuesOf(FIELDS, {
  ...f, sched_dep: f.dep_local, sched_arr: f.arr_local, actual_dep: localTime(f.actual_dep, f.dep_tz), actual_arr: localTime(f.actual_arr, f.arr_tz),
  est_dep: localTime(f.est_dep, f.dep_tz), est_arr: localTime(f.est_arr, f.arr_tz), status: f.status_override || 'auto',
});

const LIVE_TITLE: Record<string, string> = {
  actual_dep: 'Actual departure', actual_arr: 'Actual arrival', est_dep: 'Estimated departure', est_arr: 'Estimated arrival', dep_terminal: 'Departure terminal', dep_gate: 'Departure gate',
  arr_terminal: 'Arrival terminal', arr_gate: 'Arrival gate', baggage_belt: 'Baggage belt', aircraft_type: 'Aircraft', aircraft_reg: 'Registration',
};
interface RefreshResult { status?: string; sources?: unknown[]; results: { source: string; result: string; detail?: string }[] }
const RESULT_WORDS: Record<string, (d?: string) => string> = {
  updated: (d) => `updated${d ? `: ${d.split(', ').map((k) => (LIVE_TITLE[k] || k).toLowerCase()).join(', ')}` : ''}`, unchanged: () => 'nothing new',
  skipped_recent: (d) => `skipped, looked up recently${d ? ` (${d})` : ''}`, skipped_old: () => 'skipped, the flight left over 30 days ago',
  cap_reached: (d) => `skipped, monthly cap reached${d ? ` (${d})` : ''}`, not_configured: () => 'not configured, no key is set', error: (d) => `failed${d ? `: ${d}` : ''}`,
};
// The clock at an airport for a UTC instant; the date is added when it is not the scheduled day.
const clock = (iso: unknown, tz: unknown, sched: unknown) => {
  if (!iso) return null;
  const at = (v: unknown) => { try { return new Date(String(v)).toLocaleString('sv-SE', { timeZone: String(tz || 'UTC'), hour12: false }).slice(0, 16); } catch { return String(v).slice(0, 16).replace('T', ' '); } };
  const t = at(iso);
  return !sched || at(sched).slice(0, 10) === t.slice(0, 10) ? t.slice(11) : t.slice(5);
};
function LiveBlock({ f, setAsk, act }: { f: Flight & Record<string, unknown>; setAsk: (a: Ask) => void; act: (w: () => Promise<unknown>, d?: string) => Promise<boolean> }) {
  const [res, setRes] = useState<{ r?: RefreshResult; err?: string; at: Date } | null>(null);
  const [busy, setBusy] = useState(false);
  const s = (k: string) => (f[k] == null || f[k] === '' ? null : String(f[k]));
  const delay = typeof f.delay_min === 'number' ? f.delay_min : null;
  const locked = Array.isArray(f.locked_fields) ? (f.locked_fields as string[]) : [];
  const col = (title: string, rows: [string, string | null][]) => (
    <div><Text fw={600} size="sm">{title}</Text>{rows.filter(([, v]) => v).map(([k, v]) => <Text size="sm" key={k}><Text span c="dimmed">{k}: </Text>{v}</Text>)}</div>
  );
  const run = async (force: boolean) => {
    setBusy(true);
    try { const r = await api<RefreshResult>(`/flights/${f.id}/refresh`, post({ force })); setRes({ r, at: new Date() }); await act(async () => undefined); }
    catch (e) { setRes({ err: (e as Error).message, at: new Date() }); } finally { setBusy(false); }
  };
  const ask = (force: boolean) => setAsk({ title: force ? 'Force a refresh?' : 'Refresh from the data source?', body: `Looks this flight up now. This may use a call on a paid data source${force ? ', even if it was checked under 6 hours ago or the flight is over 30 days old' : ''}.`, confirm: 'Refresh', run: () => run(force) });
  return (
    <Card withBorder><Stack gap="xs">
      <Group justify="space-between"><Text fw={600}>Live details</Text>
        <Group gap="xs">{delay !== null && <Badge color={delay >= 15 ? 'red' : delay > 0 ? 'yellow' : 'green'} variant="light">{delay === 0 ? 'on time' : delay > 0 ? `+${delay} min` : `${-delay} min early`}</Badge>}
          {f.source_says_cancelled ? <Badge color="orange" variant="light">A source says cancelled</Badge> : null}</Group></Group>
      {f.source_says_cancelled ? <Text size="sm" c="dimmed">A data source reports this flight as cancelled. Set the status yourself if it is true.</Text> : null}
      <SimpleGrid cols={2}>
        {col('Departure', [['Scheduled', clock(f.sched_dep, f.dep_tz, f.sched_dep)], ['Estimated', clock(f.est_dep, f.dep_tz, f.sched_dep)], ['Actual', clock(f.actual_dep, f.dep_tz, f.sched_dep)], ['Time zone', s('dep_tz')], ['Terminal', s('dep_terminal')], ['Gate', s('dep_gate')]])}
        {col('Arrival', [['Scheduled', clock(f.sched_arr, f.arr_tz, f.sched_arr)], ['Estimated', clock(f.est_arr, f.arr_tz, f.sched_arr)], ['Actual', clock(f.actual_arr, f.arr_tz, f.sched_arr)], ['Time zone', s('arr_tz')], ['Terminal', s('arr_terminal')], ['Gate', s('arr_gate')], ['Baggage belt', s('baggage_belt')]])}
      </SimpleGrid>
      {(s('aircraft_type') || s('aircraft_reg')) && <Text size="sm"><Text span c="dimmed">Aircraft: </Text>{[s('aircraft_type'), s('aircraft_reg')].filter(Boolean).join(', ')}</Text>}
      {locked.length > 0 && <Stack gap={4}>{locked.map((k) => (
        <Group key={k} gap="xs"><Badge variant="light" color="gray">Edited by hand</Badge><Text size="sm">{LIVE_TITLE[k] || k}: sources will not overwrite it.</Text>
          <Button size="compact-xs" variant="subtle" aria-label={`Unlock ${LIVE_TITLE[k] || k}`} onClick={() => act(() => api(`/flights/${f.id}`, { method: 'PATCH', body: JSON.stringify({ unlock: [k] }) }), `${LIVE_TITLE[k] || k} unlocked: sources may fill it again`)}>Unlock</Button></Group>))}</Stack>}
      <Group gap="xs"><Button size="xs" variant="default" loading={busy} onClick={() => ask(false)}>Refresh from sources</Button>
        <Button size="xs" variant="subtle" disabled={busy} onClick={() => ask(true)}>Force</Button></Group>
      {res && <Alert color={res.err ? 'red' : 'blue'} title={res.err ? 'Refresh failed' : res.r?.results.length ? (res.r.status === 'updated' ? 'Updated from the sources' : 'Nothing new from the sources') : 'No source is switched on, so nothing was looked up.'}>
        <Text size="xs" c="dimmed">Last refreshed {res.at.toLocaleString()}</Text>{res.err && <Text size="sm">{res.err}</Text>}
        {res.r?.results.map((r) => <Text size="sm" key={r.source}><b>{r.source}: </b>{(RESULT_WORDS[r.result] ?? ((d) => `${r.result}${d ? ` ${d}` : ''}`))(r.detail)}</Text>)}</Alert>}
    </Stack></Card>
  );
}

// A duplicate answer from the server carries the id of the flight already held.
const dupOf = (e: unknown) => (e instanceof ApiError && e.data.code === 'duplicate' ? Number((e.data as { id?: number }).id) || 0 : 0);
function DupNotice({ id, onOpen }: { id: number; onOpen: (id: number) => void }) {
  return <Alert color="yellow" title="Already in your flights">This flight matches one you already have. <Button variant="subtle" size="compact-sm" onClick={() => onOpen(id)}>Open it</Button></Alert>;
}

// ---------- boarding-pass cards ----------
const STATUS_COLOR: Record<string, string> = { scheduled: 'blue', completed: 'gray', cancelled: 'red' };
const hhmm = (v?: string | null) => (v ? String(v).replace('T', ' ').slice(11, 16) : '');
const dayLabel = (d: string) => { try { return new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); } catch { return d; } };
const today = () => new Date().toLocaleDateString('en-CA');
const distanceText = (f: Flight, unit: string) => (f.distance_km != null ? `${num(unit === 'mi' ? f.distance_km / 1.609344 : f.distance_km)} ${unit}` : '');

// One flight drawn like a boarding pass: big airport codes with a plane between them, times, and a perforated stub with the date.
// `actions` replaces the click-to-open when the card holds buttons (found flights).
function Pass({ f, unit, onOpen, actions, note }: { f: Flight; unit: string; onOpen?: () => void; actions?: ReactNode; note?: string }) {
  const color = STATUS_COLOR[f.status] ?? 'gray';
  const delay = typeof (f as { delay_min?: unknown }).delay_min === 'number' ? ((f as { delay_min?: number }).delay_min as number) : null;
  const dep = hhmm(f.dep_local);
  const arr = hhmm(f.arr_local);
  return (
    <Card padding={0} className="flight-pass" tabIndex={onOpen ? 0 : undefined} style={{ cursor: onOpen ? 'pointer' : undefined, opacity: f.status === 'cancelled' ? 0.7 : 1, overflow: 'hidden' }}
      onClick={onOpen} onKeyDown={(e) => { if (onOpen && e.key === 'Enter') onOpen(); }}>
      <Group wrap="nowrap" gap={0} align="stretch">
        <Box p="md" style={{ flex: 1, minWidth: 0, borderLeft: `4px solid var(--mantine-color-${color}-6)` }}>
          <Group justify="space-between" wrap="wrap" gap={4}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase" lineClamp={1} style={{ flex: '1 1 110px', minWidth: 0 }}>{f.airline_name || f.airline_iata || 'Flight'}{flightName(f) !== 'Flight' ? ` · ${flightName(f)}` : ''}</Text>
            <Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
              {delay !== null && delay !== 0 && <Badge size="xs" color={delay >= 15 ? 'red' : delay > 0 ? 'yellow' : 'green'} variant="light">{delay > 0 ? `+${delay} min` : `${-delay} min early`}</Badge>}
              <Badge size="xs" variant="light" color={color}>{f.status}</Badge>
            </Group>
          </Group>
          <Group justify="space-between" wrap="nowrap" align="center" mt={6} gap="xs">
            <Box>
              <Text fz={30} fw={800} lh={1} ff="monospace">{f.origin_iata}</Text>
              {dep && <Text size="xs" c="dimmed">{dep}</Text>}
            </Box>
            <Box style={{ flex: 1, minWidth: 40, display: 'flex', alignItems: 'center', gap: 4, color: 'var(--mantine-color-dimmed)' }}>
              <Box style={{ flex: 1, borderTop: '2px dotted var(--mantine-color-default-border)' }} />
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path transform="rotate(90 12 12)" d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" /></svg>
              <Box style={{ flex: 1, borderTop: '2px dotted var(--mantine-color-default-border)' }} />
            </Box>
            <Box ta="right">
              <Text fz={30} fw={800} lh={1} ff="monospace">{f.dest_iata}</Text>
              {arr && <Text size="xs" c="dimmed">{arr}</Text>}
            </Box>
          </Group>
          {(distanceText(f, unit) || f.aircraft_type || note) && (
            <Text size="xs" c="dimmed" mt={6} lineClamp={1}>{[distanceText(f, unit), f.aircraft_type, note].filter(Boolean).join(' · ')}</Text>
          )}
          {actions && <Group gap="xs" mt="sm">{actions}</Group>}
        </Box>
        <Box p="md" w={{ base: 78, xs: 96 }} style={{ flex: 'none', borderLeft: '2px dashed var(--mantine-color-default-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
          <Text size="xs" c="dimmed">{f.dep_local_date.slice(0, 4)}</Text>
          <Text fw={700} lh={1.15} size="sm">{dayLabel(f.dep_local_date)}</Text>
        </Box>
      </Group>
    </Card>
  );
}

// Upcoming first (soonest on top), then the past by year, newest first.
function FlightCards({ rows, unit, onOpen }: { rows: Flight[]; unit: string; onOpen: (f: Flight) => void }) {
  const now = today();
  const up = rows.filter((f) => f.status === 'scheduled' && f.dep_local_date >= now).sort((a, b) => a.dep_local_date.localeCompare(b.dep_local_date));
  const past = rows.filter((f) => !up.includes(f)).sort((a, b) => b.dep_local_date.localeCompare(a.dep_local_date));
  const years = [...new Set(past.map((f) => f.dep_local_date.slice(0, 4)))];
  const groups: [string, Flight[]][] = [...(up.length ? [['Coming up', up] as [string, Flight[]]] : []), ...years.map((y) => [y, past.filter((f) => f.dep_local_date.startsWith(y))] as [string, Flight[]])];
  return (
    <Stack gap="lg">
      {groups.map(([title, list]) => (
        <Stack key={title} gap="xs">
          <Group gap={8}><Text fw={600}>{title}</Text><Badge variant="light" color="gray" circle={list.length < 10}>{list.length}</Badge></Group>
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
            {list.map((f) => <Pass key={f.id} f={f} unit={unit} onOpen={() => onOpen(f)} />)}
          </SimpleGrid>
        </Stack>
      ))}
    </Stack>
  );
}

export function FlightTable({ rows, unit, onOpen }: { rows: Flight[]; unit: string; onOpen: (f: Flight) => void }) {
  return (
    <Table.ScrollContainer minWidth={640}>
      <Table highlightOnHover verticalSpacing="sm">
        <Table.Thead><Table.Tr>{['Date', 'Flight', 'Route', 'Status', 'Aircraft', unit === 'mi' ? 'Miles' : 'Kilometres'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows.map((f) => (
            <Table.Tr key={f.id} style={{ cursor: 'pointer' }} tabIndex={0} onClick={() => onOpen(f)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(f); }}>
              <Table.Td>{f.dep_local_date}</Table.Td><Table.Td>{flightName(f)}</Table.Td><Table.Td fw={600}>{f.origin_iata} → {f.dest_iata}</Table.Td>
              <Table.Td><Badge variant="light" color={f.status === 'cancelled' ? 'red' : f.status === 'completed' ? 'gray' : 'brand'}>{f.status}</Badge></Table.Td>
              <Table.Td>{f.aircraft_type}</Table.Td>
              <Table.Td>{f.distance_km != null ? num(unit === 'mi' ? f.distance_km / 1.609344 : f.distance_km) : ''}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function Passport({ year, unit, onYear, airport, mapView, onMapView }: { year: string; unit: string; onYear: (y: string) => void; airport: string; mapView: MapView; onMapView: (v: MapView) => void }) {
  const q = useQuery({ queryKey: ['flights', 'stats', year], queryFn: () => api<Stats>(`/flights/stats${year ? `?year=${year}` : ''}`) });
  const all = useQuery({ queryKey: ['flights', 'stats', ''], queryFn: () => api<Stats>('/flights/stats') });
  if (q.error) return <Alert color="red">{(q.error as Error).message}</Alert>;
  const s = q.data;
  if (!s) return <Skeleton h={240} />;
  const tops: [string, Top[], (t: Top) => string][] = [
    ['Most-flown routes', s.top_routes, (t) => String(t.route)], ['Airports', s.top_airports, (t) => `${t.iata}${t.city ? `, ${t.city}` : ''}`],
    ['Airlines', s.top_airlines, (t) => t.name || String(t.iata)], ['Aircraft types', s.top_aircraft, (t) => String(t.type)],
  ];
  const d = s.delays;
  return (
    <Stack>
      <Select w={160} aria-label="Year" value={year || 'all'} allowDeselect={false} onChange={(v) => onYear(v && v !== 'all' ? v : '')}
        data={[{ value: 'all', label: 'All time' }, ...(all.data?.per_year ?? []).map((p) => ({ value: p.year, label: p.year })).reverse()]} />
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <StatCard label="Flights" value={num(s.flights)} detail={s.upcoming ? `${s.upcoming} coming up` : undefined} icon={IconPlane} />
        <StatCard label={unit === 'mi' ? 'Miles' : 'Kilometres'} value={num(unit === 'mi' ? s.distance_km / 1.609344 : s.distance_km)} detail={`${(s.distance_km / 40075).toFixed(2)} times around the Earth`} icon={IconRoute} />
        <StatCard label="Hours in the air" value={num(s.hours)} icon={IconClockHour4} />
        <StatCard label="Countries" value={num(s.countries)} detail={`${s.airports} airports, ${s.airlines} airlines`} icon={IconWorld} />
      </SimpleGrid>
      {s.map && s.map.routes.length > 0 && <SectionCard title="Route map"><Suspense fallback={<Skeleton h={300} />}><FlightMap data={s.map} airport={airport} view={mapView} onView={onMapView} /></Suspense></SectionCard>}
      {d && d.measured > 0 && <Alert title="Punctuality">{Math.round((d.on_time_rate ?? 0) * ((d.on_time_rate ?? 0) <= 1 ? 100 : 1))}% on time, average delay {d.avg_delay_min} min, {d.late_count} late ({d.measured} of {d.of} measured).</Alert>}
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        {([...tops, ['Per year', s.per_year.map((p) => ({ type: p.year, flights: p.flights })), (t: Top) => String(t.type)]] as typeof tops).map(([title, list, name]) => (
          <SectionCard key={title} title={title}>
            <Stack gap={10}>
              {list.slice(0, title === 'Per year' ? 50 : 5).map((t) => {
                const top = Math.max(1, ...list.map((x) => x.flights ?? x.visits ?? 0));
                return (
                  <Box key={name(t)}>
                    <Group justify="space-between" gap="xs" wrap="nowrap" mb={4}><Text size="sm" fw={500} truncate>{name(t)}</Text><Text size="sm" c="dimmed" fw={500}>{t.flights ?? t.visits}</Text></Group>
                    <Progress value={((t.flights ?? t.visits ?? 0) / top) * 100} size="sm" />
                  </Box>
                );
              })}
              {!list.length && <Text size="sm" c="dimmed">Nothing yet.</Text>}
            </Stack>
          </SectionCard>
        ))}
      </SimpleGrid>
    </Stack>
  );
}

function Found({ show, onShow, setAsk, onEdit }: { show: string; onShow: (s: string) => void; setAsk: (a: Ask) => void; onEdit: (c: Candidate) => void }) {
  const q = useQuery({ queryKey: ['flights', 'candidates', show], queryFn: () => api<{ candidates: Candidate[]; counts: Record<string, number> }>(`/flights/candidates?status=${show}`) });
  const act = useAct('flights');
  if (q.error) return <Alert color="red">{(q.error as Error).message}</Alert>;
  if (!q.data) return <Skeleton h={160} />;
  return (
    <Stack>
      <SegmentedControl w="fit-content" value={show} onChange={onShow} data={[['pending', 'Waiting'], ['accepted', 'Added'], ['dismissed', 'Dismissed'], ['all', 'All']].map(([value, label]) => ({ value, label }))} />
      {(() => {
        const waiting = q.data.candidates.filter((c) => c.status === 'pending' || c.status === 'new').slice(0, 100);
        return waiting.length > 1 ? <Group><Button size="xs" variant="light" onClick={() => setAsk({ title: `Accept ${waiting.length} found flights?`, body: 'Adds them exactly as found. Each is checked on its own; one already in your flights is skipped and stays in the queue.', confirm: `Accept ${waiting.length}`,
          run: () => act(async () => {
            const res = await api<{ accepted: number; results: { id: number; status: string; message?: string }[] }>('/flights/candidates/accept-all', post({ ids: waiting.map((c) => c.id) }));
            const failed = res.results.filter((r) => r.status !== 'accepted');
            if (failed.length) throw new Error(`${res.accepted} added, ${failed.length} not added: ${failed[0].message ?? 'skipped'}`);
          }, 'Found flights added') })}>Accept all shown ({waiting.length})</Button></Group> : null;
      })()}
      {!q.data.candidates.length && <EmptyState icon={IconPlaneDeparture}>No found flights here.</EmptyState>}
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
        {q.data.candidates.map((c) => (
          <Pass key={c.id} f={c} unit="mi" note={c.status !== 'pending' && c.status !== 'new' ? c.status : undefined}
            actions={c.status !== 'accepted' ? (
              <>
                <Button size="xs" onClick={() => act(() => api(`/flights/candidates/${c.id}/accept`, post({})), `Flight ${c.label} added`)}>Accept</Button>
                <Button size="xs" variant="light" onClick={() => onEdit(c)}>Edit and accept</Button>
                {c.status !== 'dismissed' && <Button size="xs" variant="default" onClick={() => setAsk({ title: `Dismiss ${c.label}?`, body: 'It leaves the queue; if found again it is not filed twice.', confirm: 'Dismiss', run: () => act(() => api(`/flights/candidates/${c.id}/dismiss`, post()), 'Found flight dismissed') })}>Dismiss</Button>}
              </>
            ) : undefined} />
        ))}
      </SimpleGrid>
    </Stack>
  );
}

export function Flights() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const adding = get('new') === '1';
  const openId = /^\d+$/.test(get('id')) ? get('id') : '';
  const tab = ['flights', 'found'].includes(get('tab')) ? get('tab') : openId || adding ? 'flights' : 'passport';
  const unit = get('unit') === 'km' ? 'km' : 'mi';
  const year = /^\d{4}$/.test(get('year')) ? get('year') : '';
  const storedView = get('map') || localStorage.getItem('hub-flights-mapview');
  const mapView: MapView = storedView === 'heat' || storedView === 'globe' ? storedView : 'routes';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('flights');
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [dup, setDup] = useState(0);
  const [cand, setCand] = useState<Candidate | null>(null);
  const settings = useQuery({ queryKey: ['flights', 'settings'], queryFn: () => api<{ home_airport?: string | { iata?: string } | null }>('/flights/settings') });
  const homeNow = (() => { const h = settings.data?.home_airport; return (typeof h === 'object' && h ? h.iata : h) ?? ''; })();
  const [home, setHome] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['flights', 'list'], queryFn: () => api<{ flights: Flight[]; total: number }>('/flights?limit=500') });
  const item = useQuery({ queryKey: ['flights', 'item', openId], queryFn: () => api<Flight & Record<string, unknown>>(`/flights/${openId}`), enabled: !!openId });
  const trips = useQuery({ queryKey: ['flights', 'trips'], queryFn: () => api<{ trips: { id: number; title: string }[] }>('/flights/trips') });
  const all = list.data?.flights ?? [];
  const needle = get('q').toLowerCase();
  const shown = all.filter((f) => (!year || f.dep_local_date.startsWith(year)) && (!get('airline') || f.airline_iata === get('airline'))
    && (!get('airport') || f.origin_iata === get('airport') || f.dest_iata === get('airport')) && (!get('status') || f.status === get('status'))
    && (!needle || [flightName(f), f.airline_name, f.origin_iata, f.dest_iata, f.aircraft_type].some((t) => t?.toLowerCase().includes(needle))));
  const choices = (name: string, label: string, values: (string | null | undefined)[]) => (
    <Select w={150} clearable placeholder={label} aria-label={label} value={get(name) || null} data={[...new Set(values.filter(Boolean) as string[])].sort()} onChange={(v) => set({ [name]: v ?? '' })} />
  );
  const fields: Field[] = [...FIELDS, { name: 'trip_id', label: 'Trip', type: 'select', options: [['', 'No trip'], ...(trips.data?.trips ?? []).map((t) => [String(t.id), t.title] as [string, string])] }];
  const body = (changed: Record<string, string | null>) => JSON.stringify('trip_id' in changed ? { ...changed, trip_id: changed.trip_id ? Number(changed.trip_id) : null } : changed);
  const close = () => { setDup(0); setCand(null); set({ id: '', new: '' }); };
  const openDup = (id: number) => { setDup(0); setCand(null); set({ id: String(id), new: '' }); };
  const guarded = async (go: () => Promise<unknown>) => { setDup(0); try { await go(); } catch (e) { const d = dupOf(e); if (d) setDup(d); throw e; } };
  const f = item.data;

  return (
    <Stack>
      <PageHeader title="Flights" description="Every flight, the passport and found flights." actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>Add flight</Button>} />
      <Group justify="space-between">
        <SegmentedControl value={tab} onChange={(v) => set({ tab: v === 'passport' ? '' : v, ...(v === 'passport' && (openId || adding) ? { id: '', new: '' } : {}) })}
          data={[{ value: 'passport', label: 'Passport' }, { value: 'flights', label: 'Flights' }, { value: 'found', label: 'Found flights' }]} />
        <SegmentedControl size="xs" value={unit} onChange={(v) => set({ unit: v === 'km' ? 'km' : '' })} data={['mi', 'km']} />
      </Group>
      {tab === 'passport' && <Passport year={year} unit={unit} onYear={(y) => set({ year: y })} airport={get('airport')} mapView={mapView} onMapView={(v) => { localStorage.setItem('hub-flights-mapview', v); set({ map: v }); }} />}
      {tab === 'found' && <Found show={['accepted', 'dismissed', 'all'].includes(get('show')) ? get('show') : 'pending'} onShow={(s) => set({ show: s === 'pending' ? '' : s })} setAsk={setAsk} onEdit={setCand} />}
      {tab === 'flights' && (
        <Card withBorder>
          <Group mb="sm" align="flex-end">
            <AirportInput label="Home airport" w={170} value={home ?? homeNow} onChange={setHome} />
            <Button variant="default" disabled={home === null || home === homeNow} onClick={() => act(async () => { await api('/flights/settings', { method: 'PUT', body: JSON.stringify({ home_airport: (home ?? '').trim() || null }) }); setHome(null); }, 'Home airport saved')}>Save home</Button>
          </Group>
          <Group mb="sm">
            <TextInput leftSection={<IconSearch size={16} />} placeholder="Search" aria-label="Search flights" value={get('q')} onChange={(e) => set({ q: e.currentTarget.value })} />
            {choices('year', 'Year', all.map((x) => x.dep_local_date.slice(0, 4)))}
            {choices('airport', 'Airport', all.flatMap((x) => [x.origin_iata, x.dest_iata]))}
            {choices('airline', 'Airline', all.map((x) => x.airline_iata))}
            {choices('status', 'Status', all.map((x) => x.status))}
            <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as 'cards' | 'table')} data={[{ value: 'cards', label: <Group gap={6} wrap="nowrap"><IconTicket size={14} />Cards</Group> }, { value: 'table', label: <Group gap={6} wrap="nowrap"><IconTable size={14} />Table</Group> }]} />
          </Group>
          {list.error ? <Alert color="red">{(list.error as Error).message}</Alert> : !list.data ? <Skeleton h={200} />
            : shown.length ? (view === 'cards' ? <FlightCards rows={shown} unit={unit} onOpen={(x) => set({ id: String(x.id), new: '' })} /> : <FlightTable rows={shown} unit={unit} onOpen={(x) => set({ id: String(x.id), new: '' })} />) : <EmptyState icon={IconPlane}>No flights match.</EmptyState>}
          {list.data && list.data.total > all.length && <Text size="xs" c="dimmed">Showing {all.length} of {list.data.total}.</Text>}
        </Card>
      )}
      {(adding || !!openId || !!cand) && (
        <DetailModal onClose={close} title={cand ? `Check before adding: ${cand.label}` : adding ? 'Add flight' : f ? `${flightName(f)} ${f.origin_iata} → ${f.dest_iata}` : 'Flight'} size={cand || adding ? 'min(640px, 94vw)' : 'min(1040px, 94vw)'}>
        {cand ? (
          <Stack>
            {dup > 0 && <DupNotice id={dup} onOpen={openDup} />}
            <Text size="sm" c="dimmed">Change anything that is wrong, then add it to your flights.</Text>
            <RecordForm key={`c${cand.id}`} fields={fields} initial={{ ...formValues(cand as unknown as Flight & Record<string, unknown>), trip_id: '' }} submit="Add to my flights"
              onSave={(c) => act(() => guarded(async () => { await api(`/flights/candidates/${cand.id}/accept`, { method: 'POST', body: body(c) }); close(); }), `Flight ${cand.label} added`)} />
          </Stack>
        ) : adding ? (
          <Stack>
            {dup > 0 && <DupNotice id={dup} onOpen={openDup} />}
            <RecordForm key="new" fields={fields} initial={{ status: 'auto' }} submit="Add flight" onSave={(c) => act(() => guarded(async () => { await api('/flights', { method: 'POST', body: body(c) }); close(); }), 'Flight added')} />
          </Stack>
        ) : item.error ? <Alert color="red">{(item.error as Error).message}</Alert> : !f ? <Skeleton h={300} /> : (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
            <Stack gap="md">
              <Pass f={f} unit={unit} />
              <LiveBlock f={f} setAsk={setAsk} act={act} />
            </Stack>
            <Stack gap="md">
            <RecordForm key={`${f.id}-${f.rev}`} fields={fields} initial={{ ...formValues(f), trip_id: String(f.trip_id ?? '') }} submit="Save"
              onSave={(c) => act(() => api(`/flights/${f.id}`, { method: 'PATCH', body: body(c) }), 'Flight saved')} />
            <Linked domain="flights" id={f.id} />
            <HistoryCompare path={`/flights/${f.id}`} current={f} history={f.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'The flight goes back to how it was then, as a new revision.', confirm: 'Restore', run: () => act(() => api(`/flights/${f.id}/restore`, post({ rev })), 'Restored') })} />
            <Button color="red" variant="subtle" onClick={() => setDoomed({ path: `/flights/${f.id}`, title: `Delete ${flightName(f)}?`, goes: ['This flight and its history'], after: close })}>Delete permanently</Button>
            </Stack>
          </SimpleGrid>
        )}

        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="flights" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
