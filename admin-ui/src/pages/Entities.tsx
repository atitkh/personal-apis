import { Alert, Anchor, Badge, Button, Card, Drawer, Group, Modal, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch, IconUsers } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Linked } from '../components/notes';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast, useAct, when } from '../components/records';
import { guard } from '../components/dirty';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';

const KINDS: [string, string][] = [['person', 'Person'], ['project', 'Project'], ['organization', 'Organization'], ['topic', 'Topic'], ['device', 'Device'], ['network', 'Network'], ['service', 'Service'], ['other', 'Other']];
const KIND = Object.fromEntries(KINDS);
const FIELDS: Field[] = [
  { name: 'kind', label: 'Kind', type: 'select', options: KINDS },
  { name: 'name', label: 'Name', required: true },
  { name: 'aliases', label: 'Other names (optional)', help: 'Separate with commas, up to 10.', wide: true },
  { name: 'notes', label: 'Notes (optional)', type: 'textarea' },
];
const REFUSALS: Record<string, string> = {
  same_entity: 'An entity cannot be merged into itself.', kind_mismatch: 'Both entities must be the same kind.',
  both_have_records: 'Both entities have a project record; one record per entity.', too_many_aliases: 'The target would end up with more than 10 other names.',
};

interface Entity {
  id: number; kind: string; name: string; aliases: string[]; notes?: string | null; link_count?: number; rev?: number;
  created_at: string; updated_at: string; history?: Revision[];
  tailscale?: { online: boolean | null; last_seen?: string | null } | null; project_record?: { slug: string } | null;
}
interface Suggestion { id: number; name: string; kind?: string; status: string; count: number; last_seen: string; example?: string | null; resolved_entity_id?: number | null }
interface Suggestions { suggestions: Suggestion[]; counts: { pending: number; accepted: number; dismissed: number } }
interface Peer { id: number; hostname: string; os?: string }
interface MergePreview { blockers: string[]; from: { label: string }; into: { id: number; label: string }; links: { moved: number; deduped: number; dropped: number }; aliases_added: string[]; revisions_kept: number; project_record?: { moves?: boolean; from?: string } | null }

const send = <T,>(method: string, path: string, body: object = {}) => api<T>(path, { method, body: JSON.stringify(body) });
const aliasList = (text: string | null) => String(text ?? '').split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
const bodyOf = (changed: Record<string, string | null>) => ('aliases' in changed ? { ...changed, aliases: aliasList(changed.aliases) } : changed);

// Stored names (authors, collaborators, owners, issuers) that match no entity. Read-only.
function Unmatched() {
  const q = useQuery({ queryKey: ['entities', 'unmatched'], queryFn: () => api<{ count: number; items: { field: string; record: { domain: string; id: string; title: string }; value: string }[] }>('/names/unmatched') });
  if (q.error) return <Alert color="red" mt="md">{(q.error as Error).message}</Alert>;
  if (!q.data?.count) return null;
  const href = ({ domain, id }: { domain: string; id: string }) => (domain === 'deadlines' ? `#/deadlines?id=${id}` : `#/${domain}/${encodeURIComponent(id)}`);
  return (
    <Card withBorder mt="md">
      <Text fw={600} mb="xs">Names not matching an entity ({q.data.count})</Text>
      <Stack gap={4}>
        {q.data.items.map((x) => (
          <Text key={`${x.field}:${x.record.id}:${x.value}`} size="sm">
            {x.value} <Text span size="xs" c="dimmed">{x.field} in </Text><Anchor size="sm" href={href(x.record)}>{x.record.title}</Anchor>
          </Text>
        ))}
      </Stack>
    </Card>
  );
}

export function Entities() {
  const { id } = useParams();
  const openId = id && /^\d+$/.test(id) ? Number(id) : null;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const act = useAct('entities');
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const kind = params.get('kind') ?? '';
  const q = params.get('q') ?? '';
  const tab = params.get('tab') === 'suggested' ? 'suggested' : 'entities';
  const show = params.get('show') ?? 'pending';
  const adding = !!params.get('new');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [accepting, setAccepting] = useState<Suggestion | null>(null);
  const [aliasing, setAliasing] = useState<Suggestion | null>(null);
  const [merging, setMerging] = useState<Entity | null>(null);
  const [into, setInto] = useState('');

  const list = useQuery({ queryKey: ['entities', 'list'], queryFn: () => api<{ entities: Entity[] }>('/entities?limit=200') });
  const sugg = useQuery({ queryKey: ['entities', 'queue', show], queryFn: () => api<Suggestions>(`/entities/suggestions?status=${show}&limit=200`) });
  const tail = useQuery({ queryKey: ['entities', 'tailscale'], queryFn: () => api<{ suggestions?: Peer[] }>('/entities/tailscale'), enabled: kind === 'device' && tab === 'entities', retry: false });
  const item = useQuery({ queryKey: ['entities', 'item', openId], queryFn: () => api<Entity>(`/entities/${openId}`), enabled: !!openId });

  const all = list.data?.entities ?? [];
  const needle = q.trim().toLowerCase();
  const shown = all.filter((e) => (!kind || e.kind === kind) && (!needle || [e.name, ...e.aliases, e.notes ?? ''].join(' ').toLowerCase().includes(needle)));
  const counts = sugg.data?.counts;
  const queue = sugg.data?.suggestions ?? [];
  const total = counts ? counts.pending + counts.accepted + counts.dismissed : 0;
  const close = () => navigate({ pathname: '/entities', search: params.toString() }, { replace: true });
  const d = item.data;

  const remove = async (e: Entity) => {
    try {
      const pre = await api<{ label: string; counts: { links: number; revisions: number } }>(`/entities/${e.id}/delete-preview`);
      setDoomed({
        path: `/entities/${e.id}`, title: `Delete ${pre.label}?`,
        goes: [`${pre.label}, its other names and notes`, `${pre.counts.links} link(s)`, `${pre.counts.revisions} revision(s)`],
        stays: ['The records it was linked to', 'Anything outside this hub'], after: close,
      });
    } catch (err) { toast((err as Error).message, 'red'); }
  };
  const preview = async () => {
    const from = merging;
    if (!from || !into) return;
    try {
      const pre = await api<MergePreview>(`/entities/${from.id}/merge-preview?into=${into}`);
      if (pre.blockers.length) { toast(REFUSALS[pre.blockers[0]] ?? 'These two cannot be merged.', 'red'); return; }
      const lines = [
        `${pre.links.moved} link(s) move to ${pre.into.label}`,
        pre.links.deduped ? `${pre.links.deduped} duplicate link(s) dropped` : '',
        pre.links.dropped ? `${pre.links.dropped} link(s) between the two disappear` : '',
        pre.aliases_added.length ? `Other names added: ${pre.aliases_added.join(', ')}` : '',
        pre.project_record?.moves ? `The project record ${pre.project_record.from} moves to ${pre.into.label}` : '',
        `${pre.revisions_kept} revision(s) of ${pre.from.label} are kept in the merge ledger`,
      ].filter(Boolean);
      setMerging(null);
      setAsk({
        title: `Merge ${pre.from.label} into ${pre.into.label}?`, confirm: 'Merge', danger: true,
        body: `${lines.join('. ')}. ${pre.from.label} is removed. The database is backed up first. This cannot be undone here.`,
        run: async () => { if (await act(() => send('POST', `/entities/${from.id}/merge`, { into: pre.into.id, confirm: true, backup: true }), `Merged into ${pre.into.label}`)) close(); },
      });
    } catch (err) { toast((err as Error).message, 'red'); }
  };

  return (
    <>
      <PageHeader title="Entities" description="The people, projects, organizations and topics your records are linked to."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1' })}>New entity</Button>} />
      <Group mb="md">
        <SegmentedControl value={tab} onChange={(v) => set({ tab: v === 'suggested' ? v : '', show: '' })}
          data={[{ value: 'entities', label: 'Entities' }, { value: 'suggested', label: counts?.pending ? `Suggested (${counts.pending})` : 'Suggested' }]} />
        {tab === 'entities' && <>
          <Select aria-label="Filter by kind" placeholder="All kinds" clearable value={kind || null} data={KINDS.map(([value, label]) => ({ value, label }))} onChange={(v) => set({ kind: v ?? '' })} />
          <TextInput aria-label="Search" placeholder="Search names and notes" leftSection={<IconSearch size={16} />} value={q} onChange={(e) => set({ q: e.currentTarget.value })} />
          <Text size="sm" c="dimmed">{shown.length} of {all.length}</Text>
        </>}
      </Group>

      {tab === 'entities' ? (
        <Stack>
          {kind === 'device' && !!tail.data?.suggestions?.length && (
            <SectionCard title={`On your tailnet, not in the registry (${tail.data.suggestions.length})`} h="auto">
              <Stack gap="xs">
                {tail.data.suggestions.map((p) => (
                  <Group key={p.id} justify="space-between">
                    <Text size="sm">{p.hostname} <Text span c="dimmed" size="xs">{p.os}</Text></Text>
                    <Group gap={4}>
                      <Button size="compact-sm" variant="light" onClick={() => act(() => send('POST', `/entities/tailscale/suggestions/${p.id}/accept`), `Added ${p.hostname}`)}>Add</Button>
                      <Button size="compact-sm" variant="subtle" color="gray" onClick={() => act(() => send('POST', `/entities/tailscale/suggestions/${p.id}/dismiss`), `Dismissed ${p.hostname}`)}>Dismiss</Button>
                    </Group>
                  </Group>
                ))}
              </Stack>
            </SectionCard>
          )}
          {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
          {list.isLoading && <Skeleton h={200} />}
          {list.data && !shown.length && <EmptyState icon={IconUsers} action={all.length ? undefined : <Button size="xs" onClick={() => set({ new: '1' })}>New entity</Button>}>{all.length ? 'No entity matches.' : 'No entities yet.'}</EmptyState>}
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
            {shown.map((e) => (
              <Card key={e.id} withBorder component="button" type="button" ta="left" style={{ cursor: 'pointer' }} onClick={() => navigate({ pathname: `/entities/${e.id}`, search: params.toString() })}>
                <Group justify="space-between" wrap="nowrap"><Text fw={600} truncate>{e.name}</Text><Badge variant="light">{KIND[e.kind] ?? e.kind}</Badge></Group>
                {!!e.aliases.length && <Text size="xs" c="dimmed">Also: {e.aliases.join(', ')}</Text>}
                {e.notes && <Text size="sm" c="dimmed" lineClamp={2}>{e.notes}</Text>}
                <Text size="xs" c="dimmed" mt={4}>{e.link_count ?? 0} link(s)</Text>
              </Card>
            ))}
          </SimpleGrid>
        </Stack>
      ) : (
        <Stack>
          <Group justify="space-between">
            <SegmentedControl size="xs" value={show} onChange={(v) => set({ show: v === 'pending' ? '' : v })}
              data={[['pending', `Waiting ${counts?.pending ?? ''}`], ['accepted', `Accepted ${counts?.accepted ?? ''}`], ['dismissed', `Dismissed ${counts?.dismissed ?? ''}`], ['all', `All ${counts ? total : ''}`]].map(([value, label]) => ({ value, label }))} />
            <Group gap="xs">
              {(show === 'pending' || show === 'all') && !!counts?.pending && <Button size="compact-sm" variant="default" onClick={() => setAsk({
                title: `Dismiss all ${counts.pending} waiting name(s)?`, body: 'They stay dismissed: later sightings only raise their counts.', confirm: 'Dismiss all',
                run: () => act(() => send('POST', '/entities/suggestions/dismiss-all'), 'Dismissed'),
              })}>Dismiss all waiting</Button>}
              {!!queue.length && <Button size="compact-sm" variant="subtle" color="red" onClick={() => setDoomed({
                path: '/entities/suggestions', title: `Delete all ${show === 'all' ? '' : show} names?`, extra: { status: show },
                goes: [`${show === 'all' ? total : counts?.[show as 'pending'] ?? queue.length} name(s)`, 'A name seen again after this is filed as new'], stays: ['Your entities and their links'], after: () => {},
              })}>Delete all</Button>}
            </Group>
          </Group>
          {sugg.error && <Alert color="red">{(sugg.error as Error).message}</Alert>}
          {sugg.data && !queue.length && <EmptyState>{show === 'pending' ? 'Nothing waiting.' : 'Nothing here.'}</EmptyState>}
          {sugg.data && !queue.length && show !== 'pending' && <Button variant="default" size="compact-sm" style={{ alignSelf: 'center' }} onClick={() => set({ show: '' })}>Back to waiting</Button>}
          {queue.map((s) => {
            const target = all.find((e) => e.id === s.resolved_entity_id);
            return (
              <Card key={s.id} withBorder>
                <Group justify="space-between">
                  <div>
                    <Text fw={600}>{s.name}</Text>
                    <Text size="xs" c="dimmed">Seen {s.count} time(s), last {when(s.last_seen)}{s.status !== 'pending' && ` · ${s.status}`}</Text>
                    {s.example && <Text size="sm" c="dimmed">“{s.example}”</Text>}
                    {target && <Anchor size="sm" href={`#/entities/${target.id}`}>{target.name}</Anchor>}
                  </div>
                  <Group gap={4}>
                    {s.status !== 'accepted' && <>
                      <Button size="compact-sm" variant="light" onClick={() => setAccepting(s)}>Add as entity</Button>
                      {!!all.length && <Button size="compact-sm" variant="default" onClick={() => { setInto(''); setAliasing(s); }}>Another name of…</Button>}
                    </>}
                    {s.status === 'pending' && <Button size="compact-sm" variant="subtle" color="gray" onClick={() => act(() => send('POST', `/entities/suggestions/${s.id}/dismiss`), 'Dismissed')}>Dismiss</Button>}
                    <Button size="compact-sm" variant="subtle" color="red" onClick={() => setDoomed({ path: `/entities/suggestions/${s.id}`, title: `Delete ${s.name}?`, goes: ['The name from the suggestions queue'], stays: ['Your entities and their links'], after: () => {} })}>Delete</Button>
                  </Group>
                </Group>
              </Card>
            );
          })}
        </Stack>
      )}

      <Unmatched />

      <Drawer opened={adding} onClose={() => guard(() => set({ new: '' }))} position="right" size="md" title="New entity" closeOnClickOutside={false}>
        {adding && <RecordForm fields={FIELDS} initial={{ kind: kind || 'person', name: '', aliases: '', notes: '' }} submit="Add entity"
          onSave={(c) => act(async () => { await send('POST', '/entities', bodyOf({ kind: kind || 'person', ...c })); set({ new: '' }); }, 'Entity added')} />}
      </Drawer>
      <Drawer opened={!!accepting} onClose={() => guard(() => setAccepting(null))} position="right" size="md" title="Add as an entity">
        {accepting && <RecordForm key={accepting.id} fields={FIELDS} initial={{ kind: accepting.kind && KIND[accepting.kind] ? accepting.kind : 'person', name: accepting.name, aliases: '', notes: '' }} submit="Add entity"
          onSave={(c) => act(async () => {
            const body = { kind: accepting.kind && KIND[accepting.kind] ? accepting.kind : 'person', name: accepting.name, notes: null, ...c, aliases: c.aliases ?? '' };
            await send('POST', `/entities/suggestions/${accepting.id}/accept`, body);
            setAccepting(null);
          }, 'Entity added')} />}
      </Drawer>
      <Modal opened={!!aliasing} onClose={() => setAliasing(null)} title={`Add “${aliasing?.name}” as another name of`}>
        <Stack>
          <Select aria-label="Entity" searchable value={into || null} onChange={(v) => setInto(v ?? '')} data={all.map((e) => ({ value: String(e.id), label: `${e.name} (${e.kind})` }))} />
          <Button disabled={!into} onClick={async () => { if (await act(() => send('POST', `/entities/suggestions/${aliasing?.id}/accept`, { entity_id: Number(into) }), 'Name added')) setAliasing(null); }}>Add name</Button>
        </Stack>
      </Modal>
      <Modal opened={!!merging} onClose={() => setMerging(null)} title={`Merge ${merging?.name} into…`}>
        <Stack>
          <Text size="sm" c="dimmed">Pick the entity that stays. Nothing changes until you confirm on the next step.</Text>
          <Select aria-label="Merge into" searchable value={into || null} onChange={(v) => setInto(v ?? '')} data={all.filter((e) => e.kind === merging?.kind && e.id !== merging?.id).map((e) => ({ value: String(e.id), label: e.name }))} />
          <Button disabled={!into} onClick={preview}>Preview</Button>
        </Stack>
      </Modal>
      <Drawer opened={!!openId} onClose={() => guard(close)} position="right" size="lg" title={d?.name ?? 'Entity'} closeOnClickOutside={false}>
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {item.isLoading && <Skeleton h={200} />}
        {d && (
          <Stack>
            <RecordForm key={`${d.id}-${d.rev}`} fields={FIELDS} initial={valuesOf(FIELDS, { ...d, aliases: d.aliases.join(', ') })} submit="Save changes"
              onSave={async (c) => { if (!Object.keys(c).length) { toast('Nothing changed'); return; } await act(() => send('PATCH', `/entities/${d.id}`, bodyOf(c)), 'Changes saved'); }} />
            <Text size="xs" c="dimmed">Added {when(d.created_at)}. Last changed {when(d.updated_at)}.</Text>
            {d.tailscale && <Text size="sm">Tailscale: {d.tailscale.online === true ? 'Online' : d.tailscale.online === false ? 'Offline' : 'Unknown'}{d.tailscale.last_seen && d.tailscale.online !== true && `, last seen ${when(d.tailscale.last_seen)}`}</Text>}
            {d.project_record && <Anchor size="sm" href={`#/projects/${d.project_record.slug}`}>Project record</Anchor>}
            <Linked domain="entities" id={d.id} />
            <HistoryCompare path={`/entities/${d.id}`} current={d} only={['kind', 'name', 'aliases', 'notes']} history={d.history ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes current, as a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `/entities/${d.id}/restore`, { rev }), `Revision ${rev} restored`) })} />
            <Group justify="space-between">
              {d.kind !== 'device' && d.kind !== 'network'
                ? <Button variant="default" onClick={() => { if (!all.some((e) => e.kind === d.kind && e.id !== d.id)) { toast('There is no other entity of this kind to merge into.', 'red'); return; } setInto(''); setMerging(d); client.invalidateQueries({ queryKey: ['entities', 'list'] }); }}>Merge into…</Button>
                : <span />}
              <Button color="red" variant="subtle" onClick={() => remove(d)}>Delete permanently</Button>
            </Group>
          </Stack>
        )}
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="entities" onClose={() => setDoomed(null)} />
    </>
  );
}
