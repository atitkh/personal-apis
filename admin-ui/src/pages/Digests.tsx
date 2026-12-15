import { Alert, Anchor, Badge, Box, Button, Card, Group, SegmentedControl, SimpleGrid, Skeleton, Stack, Text, TextInput, Textarea, Title } from '@mantine/core';
import { DetailModal } from '../components/DetailModal';
import { IconChevronLeft, IconChevronRight, IconNotebook, IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast, useAct } from '../components/records';
import { guard, useDirtyGuard } from '../components/dirty';
import { DOMAIN_WORD, fillKnown, Known, Linked, Markdown, recordHref, Wikilinks } from '../components/notes';
import { createThing, Creating, CreateThingModal, useWikiMenus } from '../components/noteEditing';
import { addDays, addWeeks, Coverage, today, weekStart } from '../components/coverage';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';

interface Digest { kind: string; period: string; rev: number; chars?: number; snippet?: string; preview?: string; links?: number; body?: string; revisions?: number; history?: Revision[]; wikilinks?: Wikilinks }

const inUtc = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
const periodName = (kind: string, period: string) => (kind === 'daily' ? inUtc(period, { weekday: 'long', month: 'short', day: 'numeric' }) : `Week ${Number(period.slice(6))}, from ${inUtc(weekStart(period), { month: 'short', day: 'numeric' })}`);
// Weekly digests sit under the month their week starts in; anything else is one unlabelled group.
const groups = (rows: Digest[], byMonth: boolean): [string, Digest[]][] => {
  if (!byMonth) return [['', rows]];
  const out = new Map<string, Digest[]>();
  for (const r of rows) {
    const m = inUtc(weekStart(r.period), { month: 'long', year: 'numeric' });
    out.set(m, [...(out.get(m) ?? []), r]);
  }
  return [...out];
};

function Editor({ body, onSave, onCancel }: { body: string; onSave: (body: string, note: string) => Promise<boolean>; onCancel: () => void }) {
  const [text, setText] = useState(body);
  const [note, setNote] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const live = useRef(text);
  live.current = text;
  const menus = useWikiMenus({ area, body: () => live.current, setBody: setText, selfId: () => null, make: async (name, kind) => { await createThing(name, kind); } });
  useDirtyGuard(text !== body);
  const esc = (e: React.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); guard(onCancel, 'Leave without saving?'); } };
  return (
    <Stack gap="sm" onKeyDown={esc}>
      <Textarea ref={area} data-mantine-stop-propagation aria-label="Digest text" description="[[ links a note or record, / opens commands." autosize minRows={12} maxRows={30} value={text}
        onChange={(e) => { setText(e.currentTarget.value); menus.typed(e.currentTarget); }} onKeyDown={(e) => { menus.key(e); }} onBlur={menus.blur} />
      {menus.popup}
      <TextInput data-mantine-stop-propagation label="Why (optional)" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      <Group justify="flex-end"><Button disabled={text === body} onClick={() => onSave(text, note)}>Save</Button></Group>
    </Stack>
  );
}

// The server's resolved and missing [[targets]], as a list under the text.
function LinkList({ links, onMissing }: { links?: Wikilinks; onMissing: (target: string) => void }) {
  const found = links?.resolved ?? [];
  const missing = links?.unresolved ?? [];
  if (!found.length && !missing.length) return null;
  return (
    <SectionCard title="Links">
      <Stack gap={4}>
        {found.map((r) => <Group key={r.target} gap="xs"><Anchor size="sm" href={recordHref(r.domain, r.id)}>{r.title}</Anchor><Text size="xs" c="dimmed">{DOMAIN_WORD[r.domain] ?? r.domain}</Text></Group>)}
        {missing.map((t) => <Group key={t} gap="xs"><Text size="sm">{t}: missing</Text><Button size="compact-xs" variant="subtle" onClick={() => onMissing(t)}>Create</Button></Group>)}
      </Stack>
    </SectionCard>
  );
}

export function Digests() {
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind') === 'weekly' ? 'weekly' : 'daily';
  const month = /^\d{4}-\d\d$/.test(params.get('month') ?? '') ? params.get('month')! : today().slice(0, 7);
  const q = (params.get('q') ?? '').slice(0, 200);
  const open = /^[\dW-]+$/.test(params.get('period') ?? '') ? params.get('period')! : '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [create, setCreate] = useState<Creating | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('digests');
  const query = q ? `q=${encodeURIComponent(q)}&kind=${kind}&limit=50` : kind === 'daily' ? `kind=daily&from=${month}-01&to=${month}-31&limit=62` : 'kind=weekly&limit=104';
  const list = useQuery({ queryKey: ['digests', 'list', query], queryFn: () => api<{ digests?: Digest[]; results?: Digest[]; bounds?: { first: string | null } }>(`/digests?${query}`) });
  const base = `/digests/${kind}/${open}`;
  const item = useQuery({ queryKey: ['digests', 'item', kind, open], queryFn: () => api<Digest>(base), enabled: !!open });
  const rows = list.data?.results ?? list.data?.digests ?? [];
  // The reader's calendar starts on the open day's month and can be paged without moving the list.
  const [paged, setPaged] = useState('');
  const calMonth = paged || open.slice(0, 7);
  const cal = useQuery({
    queryKey: ['digests', 'list', `kind=daily&from=${calMonth}-01&to=${calMonth}-31&limit=62`], enabled: !!open && kind === 'daily', placeholderData: keepPreviousData,
    queryFn: () => api<{ digests?: Digest[]; bounds?: { first: string | null } }>(`/digests?kind=daily&from=${calMonth}-01&to=${calMonth}-31&limit=62`),
  });
  const d = open && item.data?.period === open ? item.data : undefined;
  const known = useMemo(() => { const m: Known = new Map(); fillKnown(m, d?.wikilinks); return m; }, [d?.wikilinks]);
  const reset = () => { setEditing(false); setHistoryOpen(false); };
  const close = () => { set({ period: '' }); reset(); };
  useEffect(() => { reset(); setPaged(''); }, [kind, open]);
  const step = (n: number) => (kind === 'daily' ? addDays(open, n) : addWeeks(open, n));
  const go = (period: string) => guard(() => { reset(); set({ period, month: kind === 'daily' ? period.slice(0, 7) : '' }); });
  const nextAllowed = !!open && (kind === 'daily' ? step(1) : weekStart(step(1))) <= today();
  const missing = (target: string) => setCreate({ target, kind: 'person' });
  const send = (method: string, path: string, body: object) => api(path, { method, body: JSON.stringify(body) });
  const destroy = async () => {
    try {
      await api(`${base}/delete-preview`);
      setDoomed({ path: base, title: `Delete the ${kind} digest ${open}?`, after: close, goes: ['The digest and all of its revisions'] });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };

  return (
    <Stack gap="md">
      <PageHeader title="Digests" description="Daily and weekly summaries." />
      <Card padding="sm">
        <Group gap="sm">
          <SegmentedControl data={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }]} value={kind} onChange={(v) => { close(); set({ kind: v, period: '' }); }} />
          <TextInput placeholder="Search digests" aria-label="Search digests" leftSection={<IconSearch size={16} />} value={q} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
        </Group>
      </Card>
      {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
      {kind === 'daily' && !q && list.data && <Coverage month={month} first={list.data.bounds?.first ?? null} have={new Set(rows.map((r) => r.period))} onMonth={(m) => set({ month: m })} onPick={(period) => set({ period })} />}
      {list.isPending ? <Skeleton h={200} /> : !rows.length ? (
        <Card><EmptyState icon={IconNotebook}>{q ? 'No digest matches.' : kind === 'daily' ? 'No daily digest in this month. Pick another month above.' : 'No weekly digests yet.'}</EmptyState></Card>
      ) : (
        groups(rows, !q && kind === 'weekly').map(([title, items]) => (
          <div key={title || 'all'}>
            {title && <Group gap="xs" mb="xs"><Title order={5}>{title}</Title><Badge size="sm" variant="light">{items.length}</Badge></Group>}
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
              {items.map((r) => (
                <Card key={r.period} padding="sm" radius="md" className="project-card" component="button" type="button" ta="left" style={{ cursor: 'pointer', '--accent': `var(--mantine-color-${kind === 'daily' ? 'brand' : 'grape'}-6)` }}
                  onClick={() => set({ period: r.period })}>
                  <Stack gap={6} h="100%">
                    <Text fw={600}>{periodName(kind, r.period)}</Text>
                    {(r.snippet ?? r.preview) && <Text size="sm" c="dimmed" lineClamp={3}>{r.snippet ?? r.preview}</Text>}
                    <Group gap={6} mt="auto">
                      <Text size="xs" c="dimmed">{r.period}</Text>
                      {!!r.chars && <Text size="xs" c="dimmed">· {Math.max(1, Math.round(r.chars / 6)).toLocaleString()} words</Text>}
                      {!!r.links && <Badge size="xs" variant="light" color="gray">{r.links} {r.links === 1 ? 'link' : 'links'}</Badge>}
                    </Group>
                  </Stack>
                </Card>
              ))}
            </SimpleGrid>
          </div>
        ))
      )}
      {!!open && (
        <DetailModal title={`${kind === 'daily' ? 'Daily' : 'Weekly'} digest ${open}`} onClose={close} size="min(1000px, 94vw)" closeOnEscape={!historyOpen && !create}>
        {open && (
          <Group justify="space-between" mb="sm">
            <Button size="compact-sm" variant="subtle" leftSection={<IconChevronLeft size={14} />} onClick={() => go(step(-1))}>Previous {kind === 'daily' ? 'day' : 'week'}</Button>
            <Button size="compact-sm" variant="subtle" rightSection={<IconChevronRight size={14} />} disabled={!nextAllowed} onClick={() => go(step(1))}>Next {kind === 'daily' ? 'day' : 'week'}</Button>
          </Group>
        )}
        {open && kind === 'daily' && cal.data && (
          <Box mb="sm"><Coverage month={calMonth} first={cal.data.bounds?.first ?? null} have={new Set(cal.data.digests?.map((r) => r.period))} selected={open} onMonth={setPaged} onPick={(period) => { if (period !== open) go(period); }} /></Box>
        )}
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {open && !d && !item.error && <Skeleton h={200} />}
        {d && (
          <Stack gap="md">
            {editing ? <Editor key={`${kind}/${open}`} body={d.body ?? ''} onSave={async (body, note) => { const ok = await act(() => send('PATCH', base, { body, note }), 'Saved'); if (ok) setEditing(false); return ok; }} onCancel={() => setEditing(false)} />
              : <Markdown body={d.body ?? ''} known={known} onMissing={missing} />}
            <Group gap="xs">
              <Button variant="light" onClick={() => (editing ? guard(() => setEditing(false), 'Leave without saving?') : setEditing(true))}>{editing ? 'Stop editing' : 'Edit'}</Button>
              <Button variant="default" onClick={() => guard(() => { setEditing(false); setHistoryOpen(true); }, 'Leave without saving?')}>History</Button>
              <Button variant="subtle" color="red" onClick={destroy}>Delete</Button>
            </Group>
            {!editing && <LinkList links={d.wikilinks} onMissing={missing} />}
            <Linked domain="digests" id={`${kind}/${open}`} />
          </Stack>
        )}
        </DetailModal>
      )}
      {historyOpen && !!d && (
        <DetailModal title={`History of ${open}`} onClose={() => setHistoryOpen(false)} size="min(760px, 94vw)">
        {d && <HistoryCompare path={base} current={d} only={['body']} history={d.history ?? []}
          onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `${base}/restore`, { rev }), 'Restored') })} />}
        </DetailModal>
      )}
      <CreateThingModal create={create} onChange={setCreate} onCreate={async (c) => { await createThing(c.target, c.kind); await item.refetch(); }} />
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="digests" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
