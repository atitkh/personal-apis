import { Alert, Anchor, Badge, Button, Card, Group, Select, SimpleGrid, Skeleton, Stack, Switch, Text, TextInput, Textarea, ThemeIcon, Title, UnstyledButton } from '@mantine/core';
import { IconCertificate, IconMedal, IconPlus, IconTrophy } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useDirtyGuard } from '../components/dirty';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast } from '../components/records';
import { EmptyState } from '../components/ui';
import { FilePick } from './Publications';

interface Award {
  id: number; published: number; title: string; year: number; issuer: string | null; kind: string; place: number | null; description: string | null;
  file: string | null; link: string | null; link_title: string | null; history?: Revision[];
}
interface Linkable { kind: string; ref: string | number; title: string; shown: boolean }
type Draft = { title: string; year: string; issuer: string; kind: string; place: string; description: string; link: string | null; file: string | null };

const KINDS = [{ value: 'hackathon', label: 'Hackathon or competition' }, { value: 'academic', label: 'Academic' }, { value: 'other', label: 'Other' }];
const PLACES = [{ value: '', label: 'No place' }, { value: '1', label: '1st' }, { value: '2', label: '2nd' }, { value: '3', label: '3rd' }];
const placeWord = (n: number | null) => PLACES.find((p) => p.value === String(n ?? ''))?.label ?? '';
const PLACE_COLOR: Record<number, string> = { 1: 'yellow', 2: 'gray', 3: 'orange' };
const toDraft = (a?: Award): Draft => ({
  title: a?.title ?? '', year: a ? String(a.year) : String(new Date().getFullYear()), issuer: a?.issuer ?? '', kind: a?.kind ?? 'academic', place: String(a?.place ?? ''),
  description: a?.description ?? '', link: a?.link ?? null, file: a?.file ?? null,
});

function useRefresh() {
  const client = useQueryClient();
  return () => Promise.all(['portfolio', 'assets'].map((k) => client.invalidateQueries({ queryKey: [k] })));
}

// Add or edit one award. Only what changed is sent.
function AwardForm({ award, linkable, onSaved }: { award?: Award; linkable: Linkable[]; onSaved: (id: number) => void }) {
  const refresh = useRefresh();
  const before = toDraft(award);
  const [d, setD] = useState<Draft>(before);
  const [busy, setBusy] = useState(false);
  const changed = Object.fromEntries((Object.keys(d) as (keyof Draft)[]).filter((k) => d[k] !== before[k]).map((k) => [k, typeof d[k] === 'string' ? (d[k] as string).trim() || null : d[k]]));
  const dirty = Object.keys(changed).length > 0;
  useDirtyGuard(dirty && !busy);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((o) => ({ ...o, [k]: v }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = award ? await api<{ id: number }>(`/portfolio/awards/${award.id}`, { method: 'PATCH', body: JSON.stringify(changed) })
        : await api<{ id: number }>('/portfolio/awards', { method: 'POST', body: JSON.stringify({ ...d, title: d.title.trim(), place: d.place || null }) });
      await refresh();
      toast(award ? 'Saved' : 'Award added');
      onSaved(r.id);
    } catch (err) { toast((err as Error).message, 'red'); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <TextInput label="Title" required maxLength={120} value={d.title} onChange={(e) => set('title', e.currentTarget.value)} />
        <SimpleGrid cols={{ base: 1, xs: 3 }}>
          <TextInput label="Year" required maxLength={4} inputMode="numeric" value={d.year} onChange={(e) => set('year', e.currentTarget.value)} />
          <Select label="Kind" allowDeselect={false} data={KINDS} value={d.kind} onChange={(v) => set('kind', v ?? 'other')} />
          <Select label="Place" allowDeselect={false} data={PLACES} value={d.place} onChange={(v) => set('place', v ?? '')} />
        </SimpleGrid>
        <TextInput label="Given by" maxLength={160} value={d.issuer} onChange={(e) => set('issuer', e.currentTarget.value)} />
        <Select label="Won with" description="With a place, that card shows a winner badge on the website." placeholder="Nothing in the portfolio" searchable clearable value={d.link} onChange={(v) => set('link', v)}
          data={linkable.map((x) => ({ value: `${x.kind}:${x.ref}`, label: `${x.title}${x.shown ? '' : ' (hidden)'}` }))} />
        <Textarea label="Description" autosize minRows={2} maxLength={500} value={d.description} onChange={(e) => set('description', e.currentTarget.value)} />
        <FilePick label="Photo or certificate" kind="any" value={d.file} onPick={async (v) => set('file', v)} />
        <Group justify="flex-end" gap="xs">
          {award && dirty && <Button variant="default" disabled={busy} onClick={() => setD(before)}>Cancel</Button>}
          <Button type="submit" loading={busy} disabled={!d.title.trim() || !d.year.trim() || (!!award && !dirty)}>{award ? 'Save' : 'Add award'}</Button>
        </Group>
      </Stack>
    </form>
  );
}

function AwardWindow({ id, linkable, onClose }: { id: number; linkable: Linkable[]; onClose: () => void }) {
  const path = `/portfolio/awards/${id}`;
  const q = useQuery({ queryKey: ['portfolio', 'record', path], queryFn: () => api<Award & { rev: number }>(path) });
  const refresh = useRefresh();
  const [history, setHistory] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const call = async (sub: string, method: string, body: object) => {
    try { await api(`${path}${sub}`, { method, body: JSON.stringify(body) }); await refresh(); toast('Saved'); } catch (e) { toast((e as Error).message, 'red'); }
  };
  const a = q.data;
  return (
    <DetailModal title={a?.title ?? 'Award'} size="min(680px, 94vw)" onClose={onClose}>
      {!a ? q.isError ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={360} /> : (
        <Stack>
          <Group justify="space-between">
            <Switch label="Show on website" checked={!!a.published} onChange={(e) => call('/website', 'PUT', { show: e.currentTarget.checked })} />
            <Group gap="xs">
              <Button size="xs" variant="default" onClick={() => setHistory(!history)}>{history ? 'Hide history' : 'History'}</Button>
              <Button size="xs" variant="light" color="red" onClick={() => setDoomed({ path, title: `Delete ${a.title}?`, goes: ['This award', `${a.history?.length ?? 0} revisions`], stays: ['The project it was won with', 'Its photo or certificate (it stays in Assets)'], after: onClose })}>Delete…</Button>
            </Group>
          </Group>
          {history && <HistoryCompare path={path} current={a} history={a.history ?? []}
            onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'The award goes back to how it was then, as a new revision. Whether it is shown does not change.', confirm: 'Restore', run: () => call('/restore', 'POST', { rev }) })} />}
          {/* Starts over when the saved fields change, not when only the switch did: that would drop what is being typed. */}
          <AwardForm key={JSON.stringify(toDraft(a))} award={a} linkable={linkable} onSaved={() => {}} />
          {a.file && <Anchor size="sm" href={`/admin/api/assets/file?group=portfolio&name=${a.file}`} target="_blank" rel="noreferrer">Open the photo or certificate</Anchor>}
          <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
          <DeleteModal doomed={doomed} queryKey="portfolio" onClose={() => setDoomed(null)} />
        </Stack>
      )}
    </DetailModal>
  );
}

function AwardRow({ a, onOpen }: { a: Award; onOpen: () => void }) {
  const Icon = a.kind === 'hackathon' ? IconTrophy : a.kind === 'academic' ? IconCertificate : IconMedal;
  return (
    <UnstyledButton onClick={onOpen}>
      <Card padding="sm" style={{ opacity: a.published ? 1 : 0.75 }}>
        <Group wrap="nowrap" gap="md">
          <ThemeIcon variant="light" size={42} radius="md" color={a.place ? PLACE_COLOR[a.place] : 'blue'}><Icon size={22} /></ThemeIcon>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" fw={600}>{a.title}</Text>
            <Text size="xs" c="dimmed">{[a.issuer, a.link_title && `with ${a.link_title}`].filter(Boolean).join(' · ')}</Text>
          </div>
          <Group gap={4} justify="flex-end">
            {a.place && <Badge size="sm" variant="light" color={PLACE_COLOR[a.place]} tt="none">{placeWord(a.place)}</Badge>}
            {!a.published && <Badge size="sm" variant="light" color="gray" tt="none">Hidden</Badge>}
          </Group>
        </Group>
      </Card>
    </UnstyledButton>
  );
}

// The Awards tab of the Portfolio page: grouped by year, newest first.
export function PortfolioAwards({ linkable }: { linkable: Linkable[] }) {
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['portfolio', 'awards'], queryFn: () => api<{ awards: Award[] }>('/portfolio/awards') });
  const open = (id: number | null) => { const next = new URLSearchParams(params); if (id) next.set('award', String(id)); else next.delete('award'); setParams(next, { replace: true }); };
  const active = Number(params.get('award')) || null;
  if (!q.data) return q.isError ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={300} />;
  const list = q.data.awards;
  const years = [...new Set(list.map((a) => a.year))];
  return (
    <Stack>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{list.length} {list.length === 1 ? 'award' : 'awards'}, {list.filter((a) => a.published).length} on the website</Text>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>New award</Button>
      </Group>
      {!list.length && <Card><EmptyState icon={IconTrophy}>No awards yet.</EmptyState></Card>}
      {years.map((y) => (
        <Stack key={y} gap="xs">
          <Title order={5}>{y}</Title>
          {list.filter((a) => a.year === y).map((a) => <AwardRow key={a.id} a={a} onOpen={() => open(a.id)} />)}
        </Stack>
      ))}
      {active && <AwardWindow key={active} id={active} linkable={linkable} onClose={() => open(null)} />}
      {adding && (
        <DetailModal title="New award" size="min(680px, 94vw)" onClose={() => setAdding(false)}>
          <Text size="sm" c="dimmed" mb="sm">It stays hidden until you show it.</Text>
          <AwardForm linkable={linkable} onSaved={(id) => { setAdding(false); open(id); }} />
        </DetailModal>
      )}
    </Stack>
  );
}
