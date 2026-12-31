import { Alert, Anchor, Badge, Box, Button, Card, Code, CopyButton, Group, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, ThemeIcon } from '@mantine/core';
import { Icon, IconBuildingStore, IconBus, IconHome, IconMap2, IconMapPin, IconPlus, IconSchool, IconSearch, IconUserHeart, IconUsers } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, toast, useAct, HistoryCompare } from '../components/records';
import { DetailModal } from '../components/DetailModal';
import { SpotQuestion } from '../components/SpotQuestion';
import { EmptyState, PageHeader } from '../components/ui';

interface Rule { id: number; type: string; value: string | null; lat: number | null; lon: number | null; radius_m: number | null; exclude: boolean | number; priority: number }
interface Place { id: number; label: string; kind: string; notes: string | null; rev: number; rules: Rule[] }
interface Suggestion { id: number; street: string; status: string; count: number; first_seen: string; last_seen: string }
interface Queue { suggestions: Suggestion[]; counts: Record<'pending' | 'accepted' | 'dismissed', number> }
interface Hit { id: number; label: string; kind: string; matched_rule: Rule & { distance_m?: number } }
interface Resolved { match: Omit<Hit, 'matched_rule'> | null; matched_rule?: Hit['matched_rule']; confidence?: string; alternatives?: Hit[]; excluded?: Hit[] }

const KINDS = ['home', 'campus', 'family', 'friend', 'store', 'transit', 'other'];
const KIND_META: Record<string, { icon: Icon; color: string; label: string }> = {
  home: { icon: IconHome, color: 'blue', label: 'Home' }, campus: { icon: IconSchool, color: 'violet', label: 'Campus' },
  family: { icon: IconUsers, color: 'pink', label: 'Family' }, friend: { icon: IconUserHeart, color: 'teal', label: 'Friends' },
  store: { icon: IconBuildingStore, color: 'orange', label: 'Stores' }, transit: { icon: IconBus, color: 'cyan', label: 'Transit' },
  other: { icon: IconMapPin, color: 'gray', label: 'Other' },
};
const kindMeta = (k: string) => KIND_META[k] ?? KIND_META.other;
const onMap = (id: number) => `/places/map?place=${id}`;
const hasCircle = (p: Place) => p.rules.some((r) => r.type === 'radius' && !r.exclude);
const ruleChip = (r: Rule) => `${r.exclude ? 'not ' : ''}${r.type === 'radius' ? `${r.radius_m} m circle` : r.type === 'zone' ? String(r.value) : `“${r.value}”`}`;
const placeFields: Field[] = [
  { name: 'label', label: 'Name', required: true }, { name: 'kind', label: 'Kind', type: 'select', options: KINDS.map((k) => [k, k]) },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];
const ruleFields: Field[] = [
  { name: 'type', label: 'Type', type: 'select', options: [['street', 'Street: text in the address'], ['zone', 'Zone'], ['radius', 'Radius around a point']] },
  { name: 'value', label: 'Address text, zone or caption', help: 'Optional for a radius.' },
  { name: 'lat', label: 'Latitude', help: 'Radius only' }, { name: 'lon', label: 'Longitude', help: 'Radius only' },
  { name: 'radius_m', label: 'Radius in metres', help: 'Radius only' }, { name: 'priority', label: 'Priority' },
  { name: 'exclude', label: 'Effect', type: 'select', options: [['no', 'This place'], ['yes', 'Not this place']] },
];
const ruleText = (r: Rule) => `${r.exclude ? 'Not: ' : ''}${r.type} ${r.type === 'radius' ? `${r.lat}, ${r.lon} within ${r.radius_m} m` : r.value}${r.priority ? `, priority ${r.priority}` : ''}`;
const ruleBody = (changed: Record<string, string | null>) => Object.fromEntries(Object.entries(changed).map(([k, v]) => [k,
  k === 'exclude' ? v === 'yes' : v && ['lat', 'lon', 'radius_m', 'priority'].includes(k) ? Number(v) : v]));
const WORD: Record<string, string> = { pending: 'waiting ', accepted: 'named ', dismissed: 'dismissed ', all: '' };
const IMPORT_CMD = 'docker exec -i personal-hub node scripts/places-import.js - --dry-run < known-places.md';
const matched = (r: Hit['matched_rule']) => `${r.type === 'radius' ? 'circle' : r.type} rule, ${r.type === 'street' ? `“${r.value}” in the address` : r.type === 'zone' ? r.value : `${r.radius_m} m around ${r.lat}, ${r.lon}`}${r.distance_m != null ? `, ${Math.round(r.distance_m)} m away` : ''}`;

interface Dotted { lat: number; lon: number; radius_m: number; dots: [number, number][] }
interface Proposal extends Dotted { place_id: number; label: string; points: number; days: number }
interface NewSpot extends Dotted { stays: number; usual_ms: number; last_at: string; time_of_day: string; nearest: { label: string; distance_m: number } | null }

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const lasting = (ms: number) => { const m = Math.round(ms / 60000); return m < 90 ? `${m} min` : `${Math.round(m / 6) / 10} h`; };
const spotText = (s: NewSpot) => [count(s.stays, 'stay'), `about ${lasting(s.usual_ms)}`, `mostly ${s.time_of_day}`,
  ...(s.nearest ? [`${(s.nearest.distance_m / 1609.344).toFixed(1)} mi from ${s.nearest.label}`] : []), `last ${new Date(s.last_at).toLocaleDateString()}`].join(', ');

// The points around the centre and the circle that would be saved. No map.
function Dots({ spot }: { spot: Dotted }) {
  const half = Math.max(spot.radius_m, ...spot.dots.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y)))) * 1.15;
  return (
    <svg width={72} height={72} viewBox={`${-half} ${-half} ${half * 2} ${half * 2}`} role="img" aria-label={`${spot.radius_m} m circle`} style={{ flexShrink: 0 }}>
      <circle r={spot.radius_m} fill="var(--mantine-color-blue-light)" stroke="var(--mantine-color-blue-6)" strokeWidth={half / 40} />
      {spot.dots.map(([x, y], i) => <circle key={i} cx={x} cy={-y} r={half / 24} fill="var(--mantine-color-text)" />)}
    </svg>
  );
}

function NewSpotCard({ spot }: { spot: NewSpot }) {
  return (
    <Card padding="sm">
      <Group align="flex-start" wrap="nowrap">
        <Dots spot={spot} />
        <Box style={{ minWidth: 0, flex: 1, maxWidth: 460 }}><SpotQuestion spot={spot} stays={spot.stays} about={spotText(spot)} /></Box>
      </Group>
    </Card>
  );
}

// Spots to answer, from the positions of the phone. Shown only when there is one.
function Spots() {
  const act = useAct('places');
  const found = useQuery({ queryKey: ['places', 'spots'], queryFn: () => api<{ places: Proposal[]; spots: NewSpot[]; unset?: { place_id: number; label: string }[] }>('/locations/spots') });
  const answer = (action: string, body: object, done: string) => act(() => api(`/locations/spots/${action}`, { method: 'POST', body: JSON.stringify(body) }), done);
  if (found.error) return <Alert color="red">{(found.error as Error).message}</Alert>;
  const { places: proposals = [], spots = [], unset = [] } = found.data ?? {};
  return (
    <>
      {unset.length > 0 && (
        <Card padding="sm">
          <Group justify="space-between" gap="xs">
            <Text size="sm">{count(unset.length, 'place')} {unset.length === 1 ? 'has' : 'have'} no spot yet</Text>
            <Button component={Link} to={onMap(unset[0].place_id)} size="compact-md" variant="light" leftSection={<IconMap2 size={16} />}>Set {unset.length === 1 ? 'it' : 'them'} on the map</Button>
          </Group>
        </Card>
      )}
      {proposals.length > 0 && <Text fw={600}>Where is it?</Text>}
      {proposals.map((p) => (
        <Card key={p.place_id} padding="sm">
          <Group align="center" wrap="nowrap">
            <Dots spot={p} />
            <Stack gap={6} style={{ minWidth: 0, flex: 1 }}>
              <Text size="sm" fw={500}>{p.label}</Text>
              <Text size="xs" c="dimmed">{count(p.points, 'point')} on {count(p.days, 'day')}, {p.radius_m} m circle</Text>
              <Group gap="xs">
                <Button size="compact-sm" onClick={() => answer('confirm', { place_id: p.place_id }, 'Confirmed')}>Confirm</Button>
                <Button component={Link} to={onMap(p.place_id)} size="compact-sm" variant="default">Set on map</Button>
                <Button size="compact-sm" variant="subtle" onClick={() => answer('dismiss', { place_id: p.place_id }, 'Cleared')}>Not here</Button>
              </Group>
            </Stack>
          </Group>
        </Card>
      ))}
      {spots.length > 0 && <Text fw={600}>New spots</Text>}
      {spots.map((s) => <NewSpotCard key={`${s.lat},${s.lon}`} spot={s} />)}
    </>
  );
}

// Which place does an address, point or zone resolve to? Reads only: it never files a suggestion.
function CheckLocation({ onOpen, onNew }: { onOpen: (id: number) => void; onNew: () => void }) {
  const [v, setV] = useState({ geocode: '', lat: '', lon: '', zone: '' });
  const [res, setRes] = useState<Resolved | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = (name: keyof typeof v, label: string, placeholder?: string) => (
    <TextInput label={label} placeholder={placeholder} value={v[name]} autoComplete="off" onChange={(e) => setV({ ...v, [name]: e.currentTarget.value })} />
  );
  const check = async () => {
    setError('');
    const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim()).map(([k, x]) => [k, k === 'lat' || k === 'lon' ? Number(x) : x.trim()]));
    if (!Object.keys(body).length) return setError('Type an address, a latitude and longitude, or a zone.');
    setBusy(true);
    setRes(null);
    try { setRes(await api<Resolved>('/places/resolve', { method: 'POST', body: JSON.stringify(body) })); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const link = (p: { id: number; label: string }) => <Anchor component="button" type="button" size="sm" onClick={() => onOpen(p.id)}>{p.label}</Anchor>;
  const others = (title: string, hits: Hit[] | undefined, why: string) => !!hits?.length && (
    <div><Text size="sm" fw={600}>{title}</Text>{hits.map((h) => <Text key={h.id} size="sm">{link(h)}: {why}{matched(h.matched_rule)}</Text>)}</div>
  );
  return (
    <Card padding="sm" component="details">
      <Text component="summary" size="sm" fw={500} style={{ cursor: 'pointer' }}>Check a location</Text>
      <form noValidate onSubmit={(e) => { e.preventDefault(); check(); }}>
        <Stack gap="xs" mt="xs">
          {input('geocode', 'Address', 'As the phone reports it: 12 Example Ave, Springfield')}
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">{input('lat', 'Latitude')}{input('lon', 'Longitude')}{input('zone', 'Zone', 'home')}</SimpleGrid>
          <Group><Button type="submit" size="compact-sm" loading={busy}>Check</Button></Group>
          {error && <Text size="sm" c="red" role="alert">{error}</Text>}
          {res && (
            <Stack gap="xs" aria-live="polite">
              {res.match ? (
                <div>
                  <Text size="sm">Resolves to {link(res.match)} <Badge size="xs" variant="light">{res.match.kind}</Badge></Text>
                  {res.matched_rule && <Text size="sm">Why: its {matched(res.matched_rule)}.</Text>}
                  <Text size="sm">Confidence: {res.confidence === 'exact' ? 'Exact: a zone or a circle matched.' : 'Street: the address contains the text of a street rule.'}</Text>
                </div>
              ) : <Group gap="xs"><Text size="sm">No place matches this location.</Text><Button size="compact-xs" variant="light" onClick={onNew}>New place</Button></Group>}
              {others('Also matched, ranked lower', res.alternatives, '')}
              {others('Ruled out', res.excluded, 'its Not this place rule matched, ')}
            </Stack>
          )}
        </Stack>
      </form>
    </Card>
  );
}

interface Network { network: string; name: string | null; access_points: number; visits: number }
interface Wifi { networks: Network[]; noticed: (Pick<Network, 'network' | 'name'> & { elsewhere: boolean })[]; marked: Pick<Network, 'network' | 'name'>[]; by_hand?: Pick<Network, 'network' | 'name' | 'access_points'>[] }
interface Recent { network: string; name: string | null; last_at: number; now: boolean; place: { id: number; label: string } | null; by_hand: boolean }
interface RecentWifi { networks: Recent[]; unknown: { network: string; name: string | null; since: number } | null }
const NAMELESS = 'Network without a name';
const useRecentWifi = () => useQuery({ queryKey: ['places', 'wifi', 'recent'], queryFn: () => api<RecentWifi>('/locations/wifi') });
const addWifi = (id: number, network: string, by_hand: boolean, move = false) => api(`/locations/places/${id}/wifi`, { method: 'POST', body: JSON.stringify({ network, by_hand, move }) });

// A network the phone was on lately, chosen for this place. One that is at another place asks first
function AddWifi({ id, mine }: { id: number; mine: string[] }) {
  const act = useAct('places');
  const recent = useRecentWifi();
  const [ask, setAsk] = useState<Ask | null>(null);
  const list = (recent.data?.networks ?? []).filter((n) => !mine.includes(n.network));
  if (recent.error) return <Alert color="red">{(recent.error as Error).message}</Alert>;
  if (!list.length) return null;
  const add = (n: Recent, move = false) => act(() => addWifi(id, n.network, true, move), 'Added. The days since it was first seen are worked out again');
  const choose = (n: Recent) => (n.place && n.place.id !== id
    ? setAsk({ title: `Move it from ${n.place.label}?`, body: `${n.name ?? NAMELESS} says you are at ${n.place.label} now. It will count for this place only, also for past days.`, confirm: 'Move', run: () => add(n, true) })
    : add(n));
  return (
    <>
      <Select label="Add a Wi-Fi" description="Networks your phone was on lately. It counts at once, from the first time it was seen." placeholder="Choose a network" value={null}
        data={list.map((n) => ({ value: n.network, label: `${n.name ?? NAMELESS}, ${n.now ? 'on it now' : `last ${new Date(n.last_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}${n.place ? `, ${n.place.id === id ? 'this place' : n.place.label}` : ''}` }))}
        onChange={(x) => { const n = list.find((l) => l.network === x); if (n) choose(n); }} />
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

// On a network for a while that no place has
function UnknownWifi({ places }: { places: Place[] }) {
  const act = useAct('places');
  const unknown = useRecentWifi().data?.unknown;
  const data = places.filter(hasCircle).map((p) => ({ value: String(p.id), label: p.label }));
  if (!unknown || !data.length) return null;
  return (
    <Card padding="sm">
      <Group justify="space-between" gap="xs">
        <Text size="sm" style={{ overflowWrap: 'anywhere' }}>On a Wi-Fi no place has: {unknown.name ?? NAMELESS}, since {new Date(unknown.since).toLocaleTimeString([], { timeStyle: 'short' })}</Text>
        <Select aria-label="Place of this Wi-Fi" placeholder="Choose the place" searchable data={data} value={null}
          onChange={(x) => x && act(() => addWifi(Number(x), unknown.network, true), 'Added. The days since it was first seen are worked out again')} />
      </Group>
    </Card>
  );
}

// The networks that tell the hub he is here, and those that no longer do
function PlaceWifi({ id }: { id: number }) {
  const act = useAct('places');
  const wifi = useQuery({ queryKey: ['places', 'wifi', id], queryFn: () => api<Wifi>(`/locations/places/${id}/wifi`) });
  if (wifi.error) return <Alert color="red">{(wifi.error as Error).message}</Alert>;
  if (!wifi.data) return null;
  const { networks, noticed, marked, by_hand: byHand = [] } = wifi.data;
  const known = networks.length + byHand.length;
  const mark = (network: string, here: boolean) => act(() => api(`/locations/places/${id}/wifi`, { method: 'POST', body: JSON.stringify({ network, here }) }), here ? 'Counts again' : 'No longer counts for this place');
  return (
    <Stack gap="xs">
      <Text fw={600}>{known ? `Recognised by ${count(known, 'Wi-Fi network')}` : 'Not recognised by any Wi-Fi network yet'}</Text>
      {byHand.map((n) => (
        <Group key={n.network} justify="space-between" wrap="nowrap">
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{n.name ?? NAMELESS} <Text span size="xs" c="dimmed">added by hand{n.access_points > 1 ? `, ${n.access_points} access points` : ''}</Text></Text>
          <Button size="compact-xs" variant="subtle" style={{ flexShrink: 0 }} onClick={() => act(() => addWifi(id, n.network, false), 'No longer added by hand')}>Undo</Button>
        </Group>
      ))}
      {networks.map((n) => (
        <Group key={n.network} justify="space-between" wrap="nowrap">
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{n.name ?? NAMELESS} <Text span size="xs" c="dimmed">{count(n.visits, 'visit')}{n.access_points > 1 ? `, ${n.access_points} access points` : ''}</Text></Text>
          <Button size="compact-xs" variant="subtle" style={{ flexShrink: 0 }} onClick={() => mark(n.network, false)}>Not this place</Button>
        </Group>
      ))}
      {noticed.map((n) => (
        <Group key={n.network} justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>{n.name ?? NAMELESS} <Text span size="xs">{n.elsewhere ? 'seen at another place too, not used' : 'seen here, not used before a second visit'}</Text></Text>
          <Button size="compact-xs" variant="subtle" style={{ flexShrink: 0 }} onClick={() => mark(n.network, false)}>Not this place</Button>
        </Group>
      ))}
      {marked.map((n) => (
        <Group key={n.network} justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>{n.name ?? NAMELESS}, not this place</Text>
          <Button size="compact-xs" variant="subtle" style={{ flexShrink: 0 }} onClick={() => mark(n.network, true)}>Undo</Button>
        </Group>
      ))}
      <AddWifi id={id} mine={byHand.map((n) => n.network)} />
    </Stack>
  );
}

export function Places() {
  const [params, setParams] = useSearchParams();
  const kind = KINDS.includes(params.get('kind') ?? '') ? params.get('kind')! : '';
  const q = (params.get('q') ?? '').slice(0, 80);
  const queue = params.get('tab') === 'queue';
  const status = ['accepted', 'dismissed', 'all'].includes(params.get('status') ?? '') ? params.get('status')! : 'pending';
  const openId = /^\d+$/.test(params.get('id') ?? '') ? params.get('id')! : '';
  const adding = params.get('new') === '1';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ruleId, setRuleId] = useState<number | 'new' | null>(null);
  const [names, setNames] = useState<Suggestion | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('places');
  const list = useQuery({ queryKey: ['places', 'list'], queryFn: () => api<{ places: Place[] }>('/places') });
  const sugg = useQuery({ queryKey: ['places', 'queue', status], queryFn: () => api<Queue>(`/places/suggestions?status=${status}&limit=200`) });
  const item = useQuery({ queryKey: ['places', 'item', openId], queryFn: () => api<Place>(`/places/${openId}`), enabled: !!openId });
  const past = useQuery({ queryKey: ['places', 'history', openId], queryFn: () => api<{ revisions: Revision[] }>(`/places/${openId}/history`), enabled: !!openId });
  const all = list.data?.places ?? [];
  const needle = q.trim().toLowerCase();
  const shown = all.filter((p) => (!kind || p.kind === kind) && (!needle || p.label.toLowerCase().includes(needle) || (p.notes ?? '').toLowerCase().includes(needle)));
  const d = openId && String(item.data?.id) === openId ? item.data : undefined;
  const rule = d?.rules.find((r) => r.id === ruleId);
  const send = (method: string, path: string, body: object = {}) => api(path, { method, body: JSON.stringify(body) });
  const close = () => { setRuleId(null); set({ id: '' }); };
  const counts = sugg.data?.counts;
  const inStatus = counts ? (status === 'all' ? counts.pending + counts.accepted + counts.dismissed : counts[status as keyof Queue['counts']]) : 0;
  const spots = (n: number, word: string) => `${n} ${word}${n === 1 ? 'spot' : 'spots'}`;
  const dismiss = (s: Suggestion) => setAsk({ title: 'Dismiss this spot?', body: 'It leaves the queue and stays dismissed: later sightings only raise its count. You can still name it from Dismissed.', confirm: 'Dismiss',
    run: () => act(() => send('POST', `/places/suggestions/${s.id}/dismiss`), 'Dismissed') });
  const dismissAll = (n: number) => setAsk({ title: `Dismiss all ${spots(n, 'waiting ')}?`, body: 'They leave the queue and stay dismissed: later sightings only raise their counts. You can still name any of them from Dismissed.', confirm: 'Dismiss all',
    run: () => act(() => send('POST', '/places/suggestions/dismiss-all'), 'Dismissed') });
  const deleteSpot = (s: Suggestion) => setDoomed({ path: `/places/suggestions/${s.id}`, title: 'Delete this spot?', after: () => {}, done: () => 'Deleted the spot',
    goes: ['The spot from the Needs a name queue', ...(s.status === 'accepted' ? ['Only the queue entry: the place it became stays'] : [])], stays: ['Your places and their rules'] });
  const deleteAll = () => setDoomed({ path: '/places/suggestions', extra: { status }, title: `Delete all ${spots(inStatus, WORD[status])}?`, after: () => {},
    done: (r: { count: number }) => `Deleted ${spots(r.count, WORD[status])}`,
    goes: [spots(inStatus, WORD[status]), 'A street seen again after this is filed as a new spot'],
    stays: ['Your places and their rules', status === 'all' ? 'Nothing else in the queue' : 'Spots with another status'] });
  const destroy = async (p: Place) => {
    try {
      await api(`/places/${p.id}/delete-preview`);
      setDoomed({ path: `/places/${p.id}`, title: `Delete ${p.label}?`, after: close, goes: [`The place ${p.label}`, `${p.rules.length} rule(s)`, 'Its revisions'] });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };

  return (
    <Stack gap="md">
      <PageHeader title="Places" description="Where you go, and the rules that recognise it."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New place</Button>} />
      {!queue && <UnknownWifi places={all} />}
      {!queue && <Spots />}
      {(queue || !!counts?.pending) && (
        <Group gap="xs">
          <Button size="xs" variant={queue ? 'default' : 'filled'} onClick={() => set({ tab: '' })}>Places</Button>
          <Button size="xs" variant={queue ? 'filled' : 'default'} onClick={() => set({ tab: 'queue' })}>From addresses (old way)</Button>
        </Group>
      )}
      {!queue && all.length > 0 && (
        <Group gap="xs" wrap="wrap">
          <Button size="compact-md" radius="xl" variant={kind ? 'default' : 'filled'} onClick={() => set({ kind: '' })}>All <Badge ml={6} size="sm" variant="white" color="dark" circle>{all.length}</Badge></Button>
          {KINDS.filter((k) => all.some((p) => p.kind === k)).map((k) => {
            const m = kindMeta(k);
            return (
              <Button key={k} size="compact-md" radius="xl" color={m.color} variant={kind === k ? 'filled' : 'light'} leftSection={<m.icon size={14} />}
                onClick={() => set({ kind: kind === k ? '' : k })}>{m.label} <Text span ml={6} fw={700}>{all.filter((p) => p.kind === k).length}</Text></Button>
            );
          })}
        </Group>
      )}
      <Card padding="sm">
        <Group gap="sm">
          {queue ? <Select aria-label="Status" data={[{ value: 'pending', label: 'Waiting' }, { value: 'accepted', label: 'Named' }, { value: 'dismissed', label: 'Dismissed' }, { value: 'all', label: 'All' }]} value={status} allowDeselect={false} onChange={(x) => set({ status: x ?? '' })} /> : (
            <>
              <TextInput placeholder="Search places" aria-label="Search places" leftSection={<IconSearch size={16} />} value={q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
              <Select aria-label="Kind" placeholder="All kinds" clearable data={KINDS} value={kind || null} onChange={(x) => set({ kind: x ?? '' })} />
            </>
          )}
          {queue && (status === 'pending' || status === 'all') && !!counts?.pending && <Button size="compact-sm" variant="default" onClick={() => dismissAll(counts.pending)}>Dismiss all waiting ({counts.pending})</Button>}
          {queue && inStatus > 0 && <Button size="compact-sm" variant="subtle" color="red" onClick={deleteAll}>Delete all {WORD[status]}({inStatus})</Button>}
        </Group>
      </Card>
      {!queue && <CheckLocation onOpen={(id) => set({ id: String(id), new: '' })} onNew={() => set({ new: '1', id: '' })} />}
      {(list.error || sugg.error) && <Alert color="red">{((list.error || sugg.error) as Error).message}</Alert>}
      {(queue ? sugg.isPending : list.isPending) ? <Skeleton h={200} /> : queue ? (
        <Stack gap="xs">
          {!sugg.data?.suggestions.length && <Card><EmptyState icon={IconMapPin}>No {WORD[status]}spots.</EmptyState></Card>}
          {sugg.data?.suggestions.map((s) => (
            <Card key={s.id} padding="sm">
              <Group justify="space-between">
                <div><Text size="sm" fw={500}>{s.street}</Text><Text size="xs" c="dimmed">{status === 'all' ? `${WORD[s.status]}· ` : ''}Seen {s.count} time(s), first {new Date(s.first_seen).toLocaleDateString()}, last {new Date(s.last_seen).toLocaleDateString()}</Text></div>
                <Group gap="xs">
                  {s.status !== 'accepted' && (
                    <>
                      <Button size="compact-sm" onClick={() => setNames(s)}>Name it</Button>
                      <Select aria-label="Add to a place" placeholder="Add to place" searchable data={all.map((p) => ({ value: String(p.id), label: p.label }))} value={null}
                        onChange={(x) => x && act(() => send('POST', `/places/suggestions/${s.id}/accept`, { place_id: Number(x) }), 'Added')} />
                    </>
                  )}
                  {s.status === 'pending' && <Button size="compact-sm" variant="subtle" onClick={() => dismiss(s)}>Dismiss</Button>}
                  <Button size="compact-sm" variant="subtle" color="red" onClick={() => deleteSpot(s)}>Delete</Button>
                </Group>
              </Group>
            </Card>
          ))}
        </Stack>
      ) : !shown.length ? <Card><EmptyState icon={IconMapPin} action={all.length ? undefined : <Button size="xs" onClick={() => set({ new: '1', id: '' })}>New place</Button>}>{all.length ? 'No place matches.' : 'No places yet.'}</EmptyState></Card> : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
          {shown.map((p) => {
            const m = kindMeta(p.kind);
            const rules = p.rules.slice(0, 3);
            return (
              <Card key={p.id} padding="md" className="place-card" style={{ cursor: 'pointer', borderTop: `3px solid var(--mantine-color-${m.color}-6)` }} onClick={() => set({ id: String(p.id), new: '' })}>
                <Group wrap="nowrap" align="flex-start" gap="md">
                  <ThemeIcon variant="light" color={m.color} size={44} radius="md"><m.icon size={24} stroke={1.7} /></ThemeIcon>
                  <Box style={{ minWidth: 0, flex: 1 }}>
                    <Text fw={600} lineClamp={1}>{p.label}</Text>
                    <Badge size="xs" variant="light" color={m.color}>{m.label}</Badge>
                  </Box>
                </Group>
                {p.notes && <Text size="sm" c="dimmed" mt="sm" lineClamp={2}>{p.notes}</Text>}
                <Group gap={6} mt="sm">
                  {rules.map((r) => <Badge key={r.id} size="sm" variant={r.exclude ? 'outline' : 'default'} color={r.exclude ? 'red' : 'gray'} tt="none" fw={500}>{ruleChip(r)}</Badge>)}
                  {p.rules.length > rules.length && <Text size="xs" c="dimmed">+{p.rules.length - rules.length} more</Text>}
                  {p.rules.length === 0 && <Text size="xs" c="dimmed">No rules yet</Text>}
                </Group>
                <Button component={Link} to={onMap(p.id)} onClick={(e) => e.stopPropagation()} mt="sm" size="compact-sm" variant="light" leftSection={<IconMap2 size={14} />}>{hasCircle(p) ? 'Change on map' : 'Set on map'}</Button>
              </Card>
            );
          })}
        </SimpleGrid>
      )}

      {!queue && !list.isPending && !all.length && (
        <Card padding="sm">
          <Stack gap="xs">
            <Text size="sm">Or import the known-places table (Match, Label, Notes). Run it on the server; --dry-run shows what would happen, drop it to import.</Text>
            <Group gap="xs"><Code style={{ overflowWrap: 'anywhere' }}>{IMPORT_CMD}</Code>
              <CopyButton value={IMPORT_CMD}>{({ copied, copy }) => <Button size="compact-xs" variant="default" onClick={copy} aria-label="Copy the importer command">{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton></Group>
          </Stack>
        </Card>
      )}

      {(adding || !!names) && (
        <DetailModal onClose={() => { setNames(null); set({ new: '' }); }} title={names ? `Name ${names.street}` : 'New place'} size="min(560px, 94vw)">
        {!names && <Button component={Link} to="/places/map?new=1" variant="light" mb="md" leftSection={<IconMap2 size={16} />}>Find it on the map</Button>}
        {(adding || names) && <RecordForm key={names?.id ?? 'new'} fields={placeFields} initial={{ label: '', kind: 'other', notes: '' }} submit={names ? 'Name it' : 'Add place'}
          onSave={async (changed) => {
            const body = { kind: 'other', ...changed };
            if (await act(() => send('POST', names ? `/places/suggestions/${names.id}/accept` : '/places', body), 'Saved')) { setNames(null); set({ new: '' }); }
          }} />}
        </DetailModal>
      )}
      {openId && (
        <DetailModal onClose={close} title={d?.label ?? 'Place'} size="min(820px, 94vw)">
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {openId && !d && !item.error && <Skeleton h={200} />}
        {d && (
          <Stack gap="md">
            <RecordForm key={`${d.id}-${d.rev}`} fields={placeFields} initial={valuesOf(placeFields, d)} submit="Save changes"
              onSave={async (changed) => { if (Object.keys(changed).length) await act(() => send('PATCH', `/places/${d.id}`, changed), 'Saved'); else toast('Nothing changed', 'blue'); }} />
            <Group justify="space-between"><Text fw={600}>Rules</Text><Group gap="xs"><Button component={Link} to={onMap(d.id)} size="compact-sm" variant="light" leftSection={<IconMap2 size={14} />}>{hasCircle(d) ? 'Change on map' : 'Set on map'}</Button><Button size="compact-sm" variant="light" onClick={() => setRuleId('new')}>Add rule</Button></Group></Group>
            {d.rules.map((r) => (
              <Group key={r.id} justify="space-between" wrap="nowrap">
                <Text size="sm">{ruleText(r)}</Text>
                <Group gap={4} wrap="nowrap">
                  <Button size="compact-xs" variant="subtle" onClick={() => setRuleId(r.id)}>Edit</Button>
                  <Button size="compact-xs" variant="subtle" color="red" onClick={() => setAsk({ title: 'Remove this rule?', body: ruleText(r), confirm: 'Remove', danger: true, run: () => act(() => api(`/places/${d.id}/rules/${r.id}`, { method: 'DELETE' }), 'Removed') })}>Remove</Button>
                </Group>
              </Group>
            ))}
            {(ruleId === 'new' || rule) && (
              <Card withBorder>
                <RecordForm key={String(ruleId)} fields={ruleFields} submit={rule ? 'Save rule' : 'Add rule'}
                  initial={rule ? { ...valuesOf(ruleFields, rule), exclude: rule.exclude ? 'yes' : 'no' } : { type: 'street', exclude: 'no', priority: '0' }}
                  onSave={async (changed) => {
                    const body = ruleBody(rule ? changed : { type: 'street', ...changed });
                    if (await act(() => send(rule ? 'PATCH' : 'POST', `/places/${d.id}/rules${rule ? `/${rule.id}` : ''}`, body), 'Rule saved')) setRuleId(null);
                  }} />
              </Card>
            )}
            <PlaceWifi id={d.id} />
            <Group><Button variant="subtle" color="red" onClick={() => destroy(d)}>Delete place</Button></Group>
            <Linked domain="places" id={d.id} />
            <HistoryCompare path={`/places/${d.id}`} current={d} history={past.data?.revisions ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `/places/${d.id}/restore`, { rev }), 'Restored') })} />
          </Stack>
        )}
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="places" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
