import { Alert, Badge, Button, Card, Drawer, Group, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { IconListDetails, IconMoodEmpty, IconPlus, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, Values } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, toast, useAct, when, HistoryCompare } from '../components/records';
import { guard } from '../components/dirty';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';

interface Episode { id: number; kind: string; title: string; start_at: string; end_at: string | null; local_date: string; place: string | null; detail: string | null; confidence: number | null; status: string; observation_count: number; rev: number; history?: Revision[]; observations?: Line[] }
interface Line { id: number; at: string; source: string; kind: string | null; text: string; local_date: string }
interface Day { date: string; timezone: string; episodes: Episode[]; observations: { count: number; by_source: { source: string; count: number }[] } }

// Times are shown and typed in the hub's time zone, not the browser's.
const toLocal = (iso: string, tz: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16).replace(' ', 'T');
const fromLocal = (v: string, tz: string) => {
  const guess = Date.parse(`${v}Z`);
  return new Date(guess - (Date.parse(`${toLocal(new Date(guess).toISOString(), tz)}Z`) - guess)).toISOString();
};
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

const EPISODE: Field[] = [
  { name: 'title', label: 'Title', required: true, wide: true }, { name: 'kind', label: 'Kind', required: true },
  { name: 'place', label: 'Place' }, { name: 'start_at', label: 'Start', type: 'datetime-local', required: true }, { name: 'end_at', label: 'End', type: 'datetime-local' },
  { name: 'confidence', label: 'Confidence', help: '0 to 1' }, { name: 'detail', label: 'Detail', type: 'textarea' },
];
const NOTE: Field[] = [
  { name: 'text', label: 'Note', type: 'textarea', required: true }, { name: 'at', label: 'When', type: 'datetime-local', required: true },
  { name: 'kind', label: 'Kind' }, { name: 'place', label: 'Place' },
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
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('lifelog');
  const day = useQuery({ queryKey: ['lifelog', 'day', date], queryFn: () => api<Day>(`/lifelog/day/${date}`) });
  const found = useQuery({ queryKey: ['lifelog', 'search', q], queryFn: () => api<{ episodes: Episode[]; total: number }>(`/lifelog/episodes?${new URLSearchParams({ q, limit: '20', status: 'all' })}`), enabled: !!q });
  const lines = useQuery({ queryKey: ['lifelog', 'lines', date], queryFn: () => api<{ observations: Line[] }>(`/lifelog/observations?local_date=${date}&order=asc&limit=200`), enabled: raw });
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
  const row = (e: Episode, showDate = false) => (
    <Group key={e.id} justify="space-between" wrap="nowrap" align="flex-start">
      <div style={{ minWidth: 0 }}>
        <Text size="xs" c="dimmed">{showDate ? `${e.local_date} ` : ''}{toLocal(e.start_at, tz).slice(11)}{e.end_at ? ` to ${toLocal(e.end_at, tz).slice(11)}` : ''}{e.place ? `, ${e.place}` : ''}</Text>
        <Group gap={6}><Text size="sm" fw={500}>{e.title}</Text><Badge size="xs" variant="light">{e.kind}</Badge>{e.status === 'cancelled' && <Badge size="xs" color="gray">Cancelled</Badge>}</Group>
      </div>
      <Button size="compact-xs" variant="subtle" onClick={() => set({ id: String(e.id), new: '' })}>Open</Button>
    </Group>
  );
  const lineRow = (o: Line, action?: () => void) => (
    <Group key={o.id} justify="space-between" wrap="nowrap" align="flex-start">
      <div><Text size="xs" c="dimmed">{toLocal(o.at, tz).slice(11)} {o.source}{o.kind ? `, ${o.kind}` : ''}</Text><Text size="sm">{o.text}</Text></div>
      {action && <Button size="compact-xs" variant="subtle" onClick={action}>Unlink</Button>}
    </Group>
  );

  return (
    <Stack gap="md">
      <PageHeader title="Lifelog" description="What happened, day by day."
        actions={<Group gap="xs"><Button variant="default" onClick={() => set({ new: 'note', id: '' })}>Add note</Button><Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New episode</Button></Group>} />
      <Card padding="sm">
        <Group gap="sm">
          <Button variant="default" onClick={() => set({ date: shift(date, -1) })}>Previous</Button>
          <TextInput type="date" aria-label="Day" value={date} onChange={(e) => set({ date: e.currentTarget.value })} />
          <Button variant="default" onClick={() => set({ date: shift(date, 1) })}>Next</Button>
          <TextInput placeholder="Search episodes" aria-label="Search episodes" leftSection={<IconSearch size={16} />} value={q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
        </Group>
      </Card>
      {(day.error || found.error || lines.error) && <Alert color="red">{((day.error || found.error || lines.error) as Error).message}</Alert>}
      {q ? (
        <SectionCard title="Search results" description={`${found.data?.total ?? '-'}`}>
          <Stack gap="sm">{found.data?.episodes.map((e) => row(e, true))}{found.data && !found.data.episodes.length && <EmptyState icon={IconMoodEmpty}>No episode matches.</EmptyState>}</Stack>
        </SectionCard>
      ) : day.isPending ? <Skeleton h={200} /> : day.data && (
        <>
          <Group grow>
            <StatCard label="Episodes" value={day.data.episodes.length} icon={IconListDetails} />
            <StatCard label="Raw lines" value={day.data.observations.count} detail={day.data.observations.by_source.map((s) => `${s.source} ${s.count}`).join(', ')} icon={IconListDetails} color="gray" onClick={() => set({ raw: raw ? '' : '1' })} active={raw} />
          </Group>
          <SectionCard title="Episodes">
            <Stack gap="sm">{day.data.episodes.map((e) => row(e))}{!day.data.episodes.length && <EmptyState icon={IconMoodEmpty}>Nothing recorded for this day.</EmptyState>}</Stack>
          </SectionCard>
          {raw && <SectionCard title="Raw lines" description={day.data.observations.count > 200 ? 'First 200' : undefined}><Stack gap="sm">{lines.data?.observations.map((o) => lineRow(o))}</Stack></SectionCard>}
        </>
      )}

      <Drawer opened={!!adding} onClose={() => guard(() => set({ new: '' }))} position="right" size="lg" title={adding === 'note' ? 'Add note' : 'New episode'} closeOnClickOutside={false}>
        {adding && day.data && <RecordForm key={adding} fields={adding === 'note' ? NOTE : EPISODE} initial={first} submit="Add"
          onSave={async (changed) => {
            const body = typed({ ...first, ...changed }, tz);
            if (await act(() => send('POST', adding === 'note' ? '/lifelog/observations' : '/lifelog/episodes', body), 'Added')) set({ new: '' });
          }} />}
      </Drawer>
      <Drawer opened={!!openId} onClose={() => guard(() => set({ id: '' }))} position="right" size="lg" title={d?.title ?? 'Episode'} closeOnClickOutside={false}>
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
            <Linked domain="lifelog" id={d.id} />
            <HistoryCompare path={`/lifelog/episodes/${d.id}`} current={d} history={d.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `/lifelog/episodes/${d.id}/restore`, { rev }), 'Restored') })} />
          </Stack>
        )}
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="lifelog" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
