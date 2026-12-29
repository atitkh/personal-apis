import { Alert, Autocomplete, Badge, Button, Card, Checkbox, Collapse, Group, SimpleGrid, Menu, Modal, Skeleton, Stack, Text, TextInput, NativeSelect } from '@mantine/core';
import { DetailModal } from '../components/DetailModal';
import { IconCalendarEvent, IconDatabase, IconListDetails, IconMoodEmpty, IconPlus, IconSearch, IconSitemap, IconTrash } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { calendarRange, LifelogCalendar } from './LifelogCalendar';
import { LifelogTimeline } from './LifelogTimeline';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, Values } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, toast, useAct, when, HistoryCompare } from '../components/records';
import { guard } from '../components/dirty';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';

interface Episode { id: number; kind: string; title: string; start_at: string; end_at: string | null; local_date: string; place: string | null; detail: string | null; confidence: number | null; status: string; observation_count: number; rev: number; history?: Revision[]; observations?: Line[] }
interface Line { id: number; at: string; source: string; kind: string | null; text: string; local_date: string }
interface Day { date: string; timezone: string; episodes: Episode[]; observations: { count: number; first_at: string | null; last_at: string | null; by_source: { source: string | null; count: number }[]; by_kind: { kind: string | null; count: number }[] } }
interface Page { observations: Line[]; total: number }
interface Stats { observations: number; episodes: number; links: number; sources: number; approx_bytes: number; oldest: string | null; newest: string | null }
interface Source { label: string; count: number; first_seen: string; last_seen: string }

// Times are shown and typed in the hub's time zone, not the browser's.
const toLocal = (iso: string, tz: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16).replace(' ', 'T');
const fromLocal = (v: string, tz: string) => {
  const guess = Date.parse(`${v}Z`);
  return new Date(guess - (Date.parse(`${toLocal(new Date(guess).toISOString(), tz)}Z`) - guess)).toISOString();
};
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

const DayStrip = lazy(() => import('./LifelogCharts').then((m) => ({ default: m.DayStrip })));
const SourceChart = lazy(() => import('./LifelogCharts').then((m) => ({ default: m.SourceChart })));
// The hour chart reads at most 5 x 200 lines of a day, as the old admin did.
const dayLines = async (date: string) => {
  const all: Line[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await api<Page>(`/lifelog/observations?local_date=${date}&order=asc&limit=200&offset=${i * 200}`);
    all.push(...r.observations);
    if (!r.observations.length || all.length >= r.total) break;
  }
  return all;
};
// Raw lines, 200 at a time.
const useLines = (params: Record<string, string>, enabled: boolean) => useInfiniteQuery({
  queryKey: ['lifelog', 'lines', params], enabled, initialPageParam: 0,
  queryFn: ({ pageParam }) => api<Page>(`/lifelog/observations?${new URLSearchParams({ ...params, limit: '200', offset: String(pageParam) })}`),
  getNextPageParam: (last, pages) => {
    const seen = pages.reduce((n, p) => n + p.observations.length, 0);
    return last.observations.length && seen < last.total ? seen : undefined;
  },
});

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function LinkLines({ episode, tz, onLink }: { episode: Episode; tz: string; onLink: (ids: number[]) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const list = useLines({ local_date: episode.local_date, order: 'asc' }, open);
  const close = () => { setOpen(false); setPicked([]); };
  if (!open) return <Button variant="subtle" size="compact-sm" leftSection={<IconPlus size={14} />} onClick={() => setOpen(true)} style={{ alignSelf: 'flex-start' }}>Link lines from this day</Button>;
  const have = new Set(episode.observations?.map((o) => o.id));
  const lines = (list.data?.pages.flatMap((p) => p.observations) ?? []).filter((o) => !have.has(o.id));
  return (
    <Stack gap="xs">
      {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
      {list.isLoading && <Skeleton h={80} />}
      {lines.map((o) => <Checkbox key={o.id} checked={picked.includes(o.id)} label={`${toLocal(o.at, tz).slice(11)} ${o.source}${o.kind ? `, ${o.kind}` : ''}: ${o.text}`}
        onChange={(e) => { const on = e.currentTarget.checked; setPicked((p) => on ? [...p, o.id] : p.filter((id) => id !== o.id)); }} />)}
      {list.data && !lines.length && <Text size="sm" c="dimmed">No other lines on this day.</Text>}
      {list.hasNextPage && <Button variant="default" size="compact-sm" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Load more</Button>}
      <Group gap="xs">
        <Button size="compact-sm" loading={busy} disabled={!picked.length} onClick={async () => { setBusy(true); if (await onLink(picked)) close(); setBusy(false); }}>Link selected</Button>
        <Button size="compact-sm" variant="subtle" onClick={close}>Cancel</Button>
      </Group>
    </Stack>
  );
}

interface Forget { from: string; to: string; source?: string }
interface Counts { observations: number; episodes: number; links: number; location_points: number; location_visits: number; location_trips: number }
const whereabouts = (c: Counts) => c.location_points + c.location_visits + c.location_trips;
const whereaboutsText = (c: Counts) => `${plural(c.location_points, 'location point')}, ${plural(c.location_visits, 'visit')} and ${plural(c.location_trips, 'trip')}`;

// Pick a range, see what it holds, then confirm in the delete dialog. Nothing is deleted here.
function ForgetModal({ date, tz, sources, onClose, onPick }: { date: string; tz: string; sources: Source[]; onClose: () => void; onPick: (range: Forget, counts: Counts) => void }) {
  const [from, setFrom] = useState(`${date}T00:00`);
  const [to, setTo] = useState(`${date}T23:59`);
  const [source, setSource] = useState('');
  let range: Forget | null = null;
  let problem = '';
  if (!from || !to) problem = 'Pick both a start and an end.';
  else {
    const lo = fromLocal(from, tz);
    const hi = new Date(Date.parse(fromLocal(to, tz)) + 59999).toISOString(); // the end minute counts in full
    if (hi < lo) problem = 'The end is before the start.';
    else range = { from: lo, to: hi, ...(source ? { source } : {}) };
  }
  const pre = useQuery({ queryKey: ['lifelog', 'forget-preview', range], enabled: !!range, gcTime: 0, queryFn: () => api<{ counts: Counts }>(`/lifelog/forget-preview?${new URLSearchParams({ ...range! })}`) });
  const c = range ? pre.data?.counts : undefined;
  const empty = !!c && !c.observations && !c.episodes && !whereabouts(c);
  return (
    <Modal opened onClose={onClose} title="Forget a time range">
      <Stack gap="sm">
        <Text size="sm">Pick the range to remove. Nothing is deleted yet: the next step shows what goes and asks you to confirm.</Text>
        <TextInput type="datetime-local" label="From" description={`Time in ${tz}.`} value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
        <TextInput type="datetime-local" label="To" description="This minute is included." value={to} onChange={(e) => setTo(e.currentTarget.value)} />
        <NativeSelect label="Only this source (optional)" value={source} onChange={(e) => setSource(e.currentTarget.value)}
          data={[{ value: '', label: 'All sources' }, ...sources.filter((x) => x.label).map((x) => ({ value: x.label, label: x.label }))]} />
        <Text size="sm" role="status" c={problem || pre.error ? 'red' : 'dimmed'}>{problem || (pre.error ? (pre.error as Error).message
          : !c ? 'Checking what it would remove.' : empty ? 'There is nothing in that range.'
          : `This range holds ${plural(c.observations, 'raw line')}, ${plural(c.episodes, 'episode')} lying fully inside it and ${plural(c.links, 'link')}.${whereabouts(c) ? ` Also ${whereaboutsText(c)}.` : ''}`)}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button color="red" disabled={!c || empty} onClick={() => onPick(range!, c!)}>Continue</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const EPISODE: Field[] = [
  { name: 'title', label: 'Title', required: true, wide: true }, { name: 'kind', label: 'Kind', required: true },
  { name: 'place', label: 'Place', type: 'place' }, { name: 'start_at', label: 'Start', type: 'datetime-local', required: true }, { name: 'end_at', label: 'End', type: 'datetime-local' },
  { name: 'confidence', label: 'Confidence', help: '0 to 1' }, { name: 'detail', label: 'Detail', type: 'textarea' },
];
const NOTE: Field[] = [
  { name: 'text', label: 'Note', type: 'textarea', required: true }, { name: 'at', label: 'When', type: 'datetime-local', required: true },
  { name: 'kind', label: 'Kind' }, { name: 'place', label: 'Place', type: 'place' },
];
const typed = (body: Record<string, string | null>, tz: string) => Object.fromEntries(Object.entries(body).map(([k, v]) => [k,
  v && ['start_at', 'end_at', 'at'].includes(k) ? fromLocal(v, tz) : v && k === 'confidence' ? Number(v) : v]));

export function Lifelog() {
  const [params, setParams] = useSearchParams();
  const date = /^\d{4}-\d\d-\d\d$/.test(params.get('date') ?? '') ? params.get('date')! : new Date().toLocaleDateString('sv-SE');
  const q = (params.get('q') ?? '').slice(0, 80);
  const openId = /^\d+$/.test(params.get('id') ?? '') ? params.get('id')! : '';
  const adding = params.get('new') ?? '';
  const raw = params.get('raw') === '1';
  const source = params.get('source') ?? '';
  // The API refuses anything but a short lowercase word, so only that is sent.
  const kind = params.get('kind') ?? '';
  const kindParam: Record<string, string> = /^[a-z0-9_-]{1,40}$/.test(kind) ? { kind } : {};
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('lifelog');
  const [forgetting, setForgetting] = useState(false);
  const day = useQuery({ queryKey: ['lifelog', 'day', date], queryFn: () => api<Day>(`/lifelog/day/${date}`) });
  const found = useQuery({ queryKey: ['lifelog', 'search', q], queryFn: () => api<{ episodes: Episode[]; total: number }>(`/lifelog/episodes?${new URLSearchParams({ q, limit: '20', status: 'all' })}`), enabled: !!q });
  const lines = useLines({ local_date: date, order: 'asc', ...(source ? { source } : {}), ...kindParam }, raw && !q);
  const matches = useLines({ q, order: 'desc', ...(source ? { source } : {}), ...kindParam }, !!q);
  const sources = useQuery({ queryKey: ['lifelog', 'sources'], queryFn: () => api<{ sources: Source[] }>('/lifelog/sources') });
  const stats = useQuery({ queryKey: ['lifelog', 'stats'], queryFn: () => api<Stats>('/lifelog/stats') });
  const today = new Date().toLocaleDateString('sv-SE');
  const range = calendarRange(today);
  const cal = useQuery({ queryKey: ['lifelog', 'calendar', range.from, range.to], queryFn: () => api<{ days: { date: string; episodes: number; observations: number }[] }>(`/lifelog/calendar?from=${range.from}&to=${range.to}`) });
  const [showSources, setShowSources] = useState(false);
  const count = day.data?.observations.count ?? 0;
  const hourly = useQuery({ queryKey: ['lifelog', 'hourly', date], queryFn: () => dayLines(date), enabled: !!count && !q });
  const item = useQuery({ queryKey: ['lifelog', 'item', openId], queryFn: () => api<Episode>(`/lifelog/episodes/${openId}`), enabled: !!openId });
  const tz = day.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const d = openId && String(item.data?.id) === openId ? item.data : undefined;
  const send = (method: string, path: string, body: object) => api(path, { method, body: JSON.stringify(body) });
  const nowAt = `${date}T${toLocal(new Date().toISOString(), tz).slice(11)}`;
  const first: Values = adding === 'note' ? { at: nowAt } : { kind: 'other', start_at: nowAt };

  const destroy = async (e: Episode) => {
    try {
      await api(`/lifelog/episodes/${e.id}/delete-preview`);
      setDoomed({ path: `/lifelog/episodes/${e.id}`, title: `Delete ${e.title}?`, after: () => set({ id: '' }), goes: ['The episode and its revisions'], stays: ['The raw lines linked to it'] });
    } catch (x) {
      toast(`Could not check what a delete would take. ${(x as Error).message}`, 'red');
    }
  };
  const deleteCancelled = async () => {
    try {
      const { counts: c } = await api<{ counts: { episodes: number; revisions: number; observation_links: number; links: number } }>('/lifelog/cancelled/delete-preview');
      if (!c.episodes) { toast('There are no cancelled episodes to delete.', 'blue'); return; }
      setDoomed({
        path: '/lifelog/cancelled', title: `Delete ${plural(c.episodes, 'cancelled episode')}?`, backup: true,
        goes: [plural(c.episodes, 'cancelled episode'), plural(c.revisions, 'revision'), `${plural(c.observation_links, 'link')} to raw lines`, `${plural(c.links, 'link')} to other records`, 'Their entries in search'],
        stays: ['Every active episode', 'The raw lines the episodes were made from', 'Anything the episodes were linked to'],
        warn: 'Cancelled episodes can be restored; after this they cannot.',
        done: (out) => `Deleted ${plural(out.counts.episodes, 'cancelled episode')}`, after: () => set({ id: '' }),
      });
    } catch (x) {
      toast(`Could not check what a clean-up would take. ${(x as Error).message}`, 'red');
    }
  };
  const forget = (range: Forget, c: Counts) => {
    setForgetting(false);
    setDoomed({
      path: '/lifelog/observations', extra: range, title: 'Forget this time range?', backup: true,
      goes: [plural(c.observations, 'raw line'), `${plural(c.episodes, 'episode')} lying fully inside the range`, `${plural(c.links, 'link')} between lines and episodes`, 'Their entries in search',
        ...(whereabouts(c) ? [`${whereaboutsText(c)} (visits and trips that only touch the range go too)`] : [])],
      stays: ['Episodes that only overlap the range (they stay, without the links to lines that go)', 'Anything outside the range or, when a source is chosen, from other sources'],
      warn: `Range: ${when(range.from)} to ${when(range.to)}${range.source ? `, only lines from ${range.source}` : ''}.`,
      done: (out) => `Forgot ${plural(out.counts.observations, 'raw line')}, ${plural(out.counts.episodes, 'episode')} and ${plural(out.counts.links, 'link')}${whereabouts(out.counts) ? `, and ${whereaboutsText(out.counts)}` : ''}`, after: () => set({ id: '' }),
    });
  };
  const row = (e: Episode, showDate = false) => (
    <Group key={e.id} justify="space-between" wrap="nowrap" align="flex-start">
      <div style={{ minWidth: 0 }}>
        <Text size="xs" c="dimmed">{showDate ? `${e.local_date} ` : ''}{toLocal(e.start_at, tz).slice(11)}{e.end_at ? ` to ${toLocal(e.end_at, tz).slice(11)}` : ''}{e.place ? `, ${e.place}` : ''}</Text>
        <Group gap={6}><Text size="sm" fw={500}>{e.title}</Text><Badge size="xs" variant="light">{e.kind}</Badge>{e.status === 'cancelled' && <Badge size="xs" color="gray">Cancelled</Badge>}</Group>
      </div>
      <Button size="compact-xs" variant="subtle" onClick={() => set({ id: String(e.id), new: '' })}>Open</Button>
    </Group>
  );
  const lineRow = (o: Line, action?: () => void, showDate = false) => (
    <Group key={o.id} justify="space-between" wrap="nowrap" align="flex-start">
      <div><Text size="xs" c="dimmed">{showDate ? `${o.local_date} ` : ''}{toLocal(o.at, tz).slice(11)} {o.source}{o.kind ? `, ${o.kind}` : ''}</Text><Text size="sm">{o.text}</Text></div>
      {action && <Button size="compact-xs" variant="subtle" onClick={action}>Unlink</Button>}
    </Group>
  );

  const by = <T extends { count: number }>(list: T[], name: (x: T) => string | null) => list.map((x) => `${name(x) ?? 'unknown'} ${x.count}`).join(', ');
  const kinds = [...new Set([...(day.data?.observations.by_kind ?? []), ...(matches.data?.pages.flatMap((p) => p.observations) ?? [])].flatMap((x) => (x.kind ? [x.kind] : [])))].sort();
  const picker = (
    <Group grow>
      <NativeSelect aria-label="Filter by source" value={source} onChange={(e) => set({ source: e.currentTarget.value })}
        data={[{ value: '', label: 'All sources' }, ...(sources.data?.sources.filter((x) => x.label).map((x) => ({ value: x.label, label: x.label })) ?? [])]} />
      <Autocomplete aria-label="Filter by kind" placeholder="All kinds" value={kind} data={kinds} maxLength={40} onChange={(v) => set({ kind: v.trim().toLowerCase() })} />
    </Group>
  );
  const lineList = (list: typeof lines, showDate: boolean, empty: string) => {
    const all = list.data?.pages.flatMap((p) => p.observations) ?? [];
    const total = list.data?.pages[list.data.pages.length - 1]?.total ?? 0;
    return (
      <Stack gap="sm">
        {list.isLoading && <Skeleton h={80} />}
        {all.map((o) => lineRow(o, undefined, showDate))}
        {list.data && <Text size="xs" c="dimmed">{total ? `Showing ${all.length} of ${total}` : empty}</Text>}
        {list.hasNextPage && <Button variant="default" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Load more</Button>}
      </Stack>
    );
  };
  const failed = day.error || found.error || lines.error || matches.error || sources.error || stats.error || hourly.error;

  return (
    <Stack gap="md">
      <PageHeader title="Lifelog" description="What happened, day by day."
        actions={<Group gap="xs"><Menu position="bottom-end"><Menu.Target><Button variant="default">Manage</Button></Menu.Target><Menu.Dropdown>
          <Menu.Item color="red" leftSection={<IconTrash size={14} />} disabled={!day.data} onClick={() => setForgetting(true)}>Forget a time range…</Menu.Item>
          <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={deleteCancelled}>Delete all cancelled…</Menu.Item>
        </Menu.Dropdown></Menu><Button variant="default" onClick={() => set({ new: 'note', id: '' })}>Add note</Button><Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New episode</Button></Group>} />
      {stats.data && (
        <Card padding="sm">
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
            <StatCard label="Raw lines" value={stats.data.observations.toLocaleString()} detail={`${(stats.data.approx_bytes / 1048576).toFixed(1)} MB`} icon={IconDatabase} color="gray" />
            <StatCard label="Episodes" value={stats.data.episodes.toLocaleString()} detail={`${stats.data.links.toLocaleString()} links to lines`} icon={IconListDetails} />
            <StatCard label="Sources" value={stats.data.sources} detail={sources.data?.sources.filter((x) => x.label).map((x) => x.label).slice(0, 3).join(', ')} icon={IconSitemap} color="teal" onClick={() => setShowSources((v) => !v)} active={showSources} />
            <StatCard label="Since" value={stats.data.oldest ? new Date(stats.data.oldest).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '-'} detail={stats.data.newest ? `latest ${when(stats.data.newest)}` : undefined} icon={IconCalendarEvent} color="grape" />
          </SimpleGrid>
          <Collapse in={showSources}>
            <Stack gap="xs" mt="sm">
              {!!sources.data?.sources.length && <Suspense fallback={<Skeleton h={200} />}><SourceChart sources={sources.data.sources} /></Suspense>}
              {sources.data?.sources.map((x) => <Text key={x.label} size="xs" c="dimmed">{x.label || 'unknown'}: {x.count} lines, last seen {when(x.last_seen)}</Text>)}
            </Stack>
          </Collapse>
        </Card>
      )}
      <Card padding="sm">
        <Group gap="sm">
          <Button variant="default" onClick={() => set({ date: shift(date, -1) })}>Previous</Button>
          <TextInput type="date" aria-label="Day" value={date} onChange={(e) => set({ date: e.currentTarget.value })} />
          <Button variant="default" onClick={() => set({ date: shift(date, 1) })}>Next</Button>
          <TextInput placeholder="Search all days" aria-label="Search episodes and raw lines" leftSection={<IconSearch size={16} />} value={q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
        </Group>
      </Card>
      {!q && (
        <Card padding="sm" style={{ minWidth: 0 }}>
          {cal.data ? <LifelogCalendar range={range} days={cal.data.days} selected={date} today={today} onPick={(d) => set({ date: d })} /> : cal.error ? <Text size="sm" c="red">{(cal.error as Error).message}</Text> : <Skeleton h={140} />}
        </Card>
      )}
      {failed && <Alert color="red">{(failed as Error).message}</Alert>}
      {q ? (
        <>
        <SectionCard title="Search results" description={`${found.data?.total ?? '-'}`}>
          <Stack gap="sm">{found.data?.episodes.map((e) => row(e, true))}{found.data && !found.data.episodes.length && <EmptyState icon={IconMoodEmpty}>No episode matches.</EmptyState>}</Stack>
        </SectionCard>
        <SectionCard title="Raw lines"><Stack gap="sm">{picker}{lineList(matches, true, 'No raw lines match that search.')}</Stack></SectionCard>
        </>
      ) : day.isPending ? <Skeleton h={200} /> : day.data && (
        <>
          <Group grow>
            <StatCard label="Episodes this day" value={day.data.episodes.length} icon={IconListDetails} />
            <StatCard label="Raw lines this day" value={day.data.observations.count} detail={by(day.data.observations.by_source, (x) => x.source)} icon={IconListDetails} color="gray" onClick={() => set({ raw: raw ? '' : '1' })} active={raw} />
          </Group>
          <SectionCard title="24 hours">
            <Stack gap="sm">
              <Suspense fallback={<Skeleton h={160} />}>
                <DayStrip date={date} tz={tz} episodes={day.data.episodes} lines={hourly.data ?? []} total={count} onOpen={(id) => set({ id: String(id), new: '' })} />
              </Suspense>
              <Text size="sm" c="dimmed">{count
                ? `${count} raw lines from ${by(day.data.observations.by_source, (x) => x.source)}. Kinds: ${by(day.data.observations.by_kind, (x) => x.kind)}. First ${toLocal(day.data.observations.first_at!, tz).slice(11)}, last ${toLocal(day.data.observations.last_at!, tz).slice(11)}.`
                : 'No raw lines this day.'}</Text>
            </Stack>
          </SectionCard>
          <SectionCard title="Episodes">
            <Stack gap="sm"><LifelogTimeline episodes={day.data.episodes} lineKinds={(hourly.data ?? []).map((l) => l.kind ?? '')} tz={tz} onOpen={(id) => set({ id: String(id), new: '' })} />{!day.data.episodes.length && <EmptyState icon={IconMoodEmpty} action={<Button size="xs" onClick={() => set({ new: 'note', id: '' })}>Add note</Button>}>Nothing recorded for this day.</EmptyState>}</Stack>
          </SectionCard>
          {raw && <SectionCard title="Raw lines"><Stack gap="sm">{picker}{lineList(lines, false, 'No raw lines match.')}</Stack></SectionCard>}
        </>
      )}


      {!!adding && (
        <DetailModal title={adding === 'note' ? 'Add note' : 'New episode'} onClose={() => set({ new: '' })} size="min(760px, 94vw)">
        {adding && day.data && <RecordForm key={adding} fields={adding === 'note' ? NOTE : EPISODE} initial={first} submit="Add"
          onSave={async (changed) => {
            const body = typed({ ...first, ...changed }, tz);
            if (await act(() => send('POST', adding === 'note' ? '/lifelog/observations' : '/lifelog/episodes', body), 'Added')) set({ new: '' });
          }} />}
        </DetailModal>
      )}
      {!!openId && (
        <DetailModal title={d?.title ?? 'Episode'} onClose={() => set({ id: '' })} size="min(760px, 94vw)">
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {openId && !d && !item.error && <Skeleton h={200} />}
        {d && (
          <Stack gap="md">
            <Text size="xs" c="dimmed">{when(d.start_at)}, revision {d.rev}</Text>
            <RecordForm key={`${d.id}-${d.rev}`} fields={EPISODE} submit="Save changes"
              initial={{ title: d.title, kind: d.kind, place: d.place ?? '', detail: d.detail ?? '', confidence: String(d.confidence ?? ''), start_at: toLocal(d.start_at, tz), end_at: d.end_at ? toLocal(d.end_at, tz) : '' }}
              onSave={async (changed) => { if (Object.keys(changed).length) await act(() => send('PATCH', `/lifelog/episodes/${d.id}`, typed(changed, tz)), 'Saved'); else toast('Nothing changed', 'blue'); }} />
            <Group gap="xs">
              <Button variant="light" onClick={() => act(() => send('PATCH', `/lifelog/episodes/${d.id}`, { status: d.status === 'cancelled' ? 'active' : 'cancelled' }), 'Saved')}>{d.status === 'cancelled' ? 'Reactivate' : 'Cancel episode'}</Button>
              <Button variant="subtle" color="red" onClick={() => destroy(d)}>Delete</Button>
            </Group>
            {!!d.observations?.length && <Stack gap="xs"><Text fw={600}>Linked lines</Text>{d.observations.map((o) => lineRow(o, () => act(() => send('POST', `/lifelog/episodes/${d.id}/observations/unlink`, { observation_ids: [o.id] }), 'Unlinked')))}</Stack>}
            <LinkLines key={d.id} episode={d} tz={tz} onLink={(ids) => act(() => send('POST', `/lifelog/episodes/${d.id}/observations`, { observation_ids: ids }), `${plural(ids.length, 'line')} linked`)} />
            <Linked domain="lifelog" id={d.id} />
            <HistoryCompare path={`/lifelog/episodes/${d.id}`} current={d} history={d.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `/lifelog/episodes/${d.id}/restore`, { rev }), 'Restored') })} />
          </Stack>
        )}
        </DetailModal>
      )}
      {forgetting && <ForgetModal date={date} tz={tz} sources={sources.data?.sources ?? []} onClose={() => setForgetting(false)} onPick={forget} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="lifelog" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
