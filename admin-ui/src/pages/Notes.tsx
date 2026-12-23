import { Anchor, Badge, Button, Card, Chip, Group, SegmentedControl, SimpleGrid, Skeleton, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { Fold } from '../components/Fold';
import { IconNotes, IconPin, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DeleteModal, Doomed, toast, useAct, when } from '../components/records';
import { EmptyState, PageHeader } from '../components/ui';

interface Row { id: number; title: string; kind: string; tags: string[]; pinned?: boolean; preview?: string; updated_at: string; updated_by: string }
interface Facets { total: number; pinned: number; removed: number; kinds: { kind: string; count: number }[]; tags: { tag: string; count: number }[] }

export async function purgeNote(id: number): Promise<Omit<Doomed, 'after'> | null> {
  try {
    const pre = await api<{ label: string; counts: { links: number; revisions: number } }>(`/notes/${id}/delete-preview`);
    return {
      path: `/notes/${id}`,
      title: `Delete ${pre.label} permanently?`,
      goes: ['This note and its text', `${pre.counts.links} link(s)`, `${pre.counts.revisions} revision(s)`],
      stays: ['The records and notes it linked to', 'Anything outside this hub'],
    };
  } catch (e) {
    toast((e as Error).message, 'red');
    return null;
  }
}

export function Notes() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind') ?? '';
  const tag = params.get('tag') ?? '';
  const q = params.get('q') ?? '';
  const pinned = params.get('pinned') === '1';
  const trash = params.get('removed') === '1';
  const view = params.get('view') === 'table' ? 'table' : 'cards';
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('notes');

  const query = new URLSearchParams({ ...(kind && { kind }), ...(tag && { tag }), ...(q && { q }), ...(pinned && { pinned: '1' }), ...(trash && { removed: '1' }), limit: '200' }).toString();
  const list = useQuery({ queryKey: ['notes', 'list', query], queryFn: () => api<{ notes: Row[]; total: number }>(`/notes?${query}`) });
  const facets = useQuery({ queryKey: ['notes', 'facets'], queryFn: () => api<Facets>('/notes/facets') });
  const missing = useQuery({ queryKey: ['notes', 'missing'], queryFn: () => api<{ missing: { target: string; count: number }[] }>('/notes/missing?limit=12'), enabled: !trash });

  const put = (name: string, value: string) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (value) next.set(name, value); else next.delete(name);
    return next;
  });
  const newPath = `/notes/new?${new URLSearchParams({ ...(kind && { kind }), ...(tag && { tag }) })}`;

  // n starts a new note, unless a field or dialog has the keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (e.key !== 'n' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      navigate(newPath);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navigate, newPath]);

  const f = facets.data;
  const rows = list.data?.notes ?? [];
  const tags = f ? [...(tag && !f.tags.some((t) => t.tag === tag) ? [{ tag, count: 0 }] : []), ...f.tags].slice(0, 24) : [];
  const error = list.error ?? facets.error;
  // Pinned first under its own heading; with nothing pinned (or in the trash) there is one unlabelled grid.
  const pins = trash ? [] : rows.filter((n) => n.pinned);
  const sections: [string, Row[]][] = pins.length ? [['Pinned', pins], ['Recent', rows.filter((n) => !n.pinned)]].filter(([, x]) => x.length) as [string, Row[]][] : [['', rows]];
  const trashActions = (n: Row) => (
    <Group gap={4} wrap="nowrap">
      <Button size="compact-xs" variant="light" onClick={() => act(() => api(`/notes/${n.id}/untrash`, { method: 'POST' }), 'Note put back')}>Put back</Button>
      <Button size="compact-xs" variant="subtle" color="red" onClick={async () => { const d = await purgeNote(n.id); if (d) setDoomed({ ...d, after: () => {} }); }}>Delete permanently</Button>
    </Group>
  );

  return (
    <Stack>
      <PageHeader title="Notes" description="Pages in markdown. [[Double brackets]] link a note, a person or any record. Press n for a new note."
        actions={<Button component={Link} to={newPath} leftSection={<IconPlus size={16} />}>New note</Button>} />
      <Group gap="sm">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); put('q', text.trim()); }} style={{ flex: 1, minWidth: 220 }}>
          <TextInput type="search" aria-label="Search notes by title, text or tag" placeholder="Search notes, then Enter" leftSection={<IconSearch size={16} />} value={text}
            onChange={(e) => { setText(e.currentTarget.value); if (!e.currentTarget.value) put('q', ''); }} />
        </form>
        {(!!f?.removed || trash) && (
          <Button variant="subtle" color="gray" leftSection={<IconTrash size={16} />} onClick={() => setParams(trash ? {} : { removed: '1' })}>
            {trash ? 'Back to notes' : `Trash (${f?.removed})`}
          </Button>
        )}
      </Group>
      {f && !trash && (
        <Stack gap={6}>
          <Group gap={6}>
            <Chip checked={!kind} onChange={() => put('kind', '')}>All ({f.total})</Chip>
            {f.kinds.map((k) => <Chip key={k.kind} checked={kind === k.kind} onChange={() => put('kind', kind === k.kind ? '' : k.kind)}>{k.kind} ({k.count})</Chip>)}
            <Chip checked={pinned} onChange={() => put('pinned', pinned ? '' : '1')}>Pinned ({f.pinned})</Chip>
          </Group>
          {!!tags.length && <Fold label={tag ? `Tag: #${tag}` : `Tags (${tags.length})`}><Group gap={6}>{tags.map((t) => <Chip key={t.tag} size="xs" variant="light" checked={tag === t.tag} onChange={() => put('tag', tag === t.tag ? '' : t.tag)}>#{t.tag}</Chip>)}</Group></Fold>}
        </Stack>
      )}
      {error && <Text c="red" role="alert">{(error as Error).message}</Text>}
      {list.isLoading ? <Skeleton h={200} /> : !rows.length ? (
        <Card><EmptyState icon={IconNotes}>{trash ? 'The trash is empty.' : kind || tag || q || pinned ? 'No note matches. Try other words, or clear the filters.' : 'No notes yet.'}</EmptyState></Card>
      ) : (
        <Stack gap="md">
          <Group justify="space-between">
            <Text size="xs" c="dimmed">{trash ? `${list.data?.total} note(s) in the trash` : `${rows.length} of ${f?.total ?? rows.length} notes`}</Text>
            <SegmentedControl aria-label="View" size="xs" value={view} onChange={(v) => put('view', v === 'table' ? v : '')} data={[{ value: 'cards', label: 'Cards' }, { value: 'table', label: 'Table' }]} />
          </Group>
          {view === 'table' ? (
            <Card padding={0}>
              <Table.ScrollContainer minWidth={640}>
                <Table verticalSpacing="sm" horizontalSpacing="md" highlightOnHover>
                  <Table.Thead><Table.Tr>{['Title', 'Kind', 'Tags', 'Updated', ...(trash ? [''] : [])].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
                  <Table.Tbody>
                    {rows.map((n) => (
                      <Table.Tr key={n.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/notes/${n.id}`)}>
                        <Table.Td><Group gap={6} wrap="nowrap">{n.pinned && <IconPin size={14} aria-label="Pinned" />}<Anchor component={Link} to={`/notes/${n.id}`} size="sm" fw={600} c="inherit" onClick={(e) => e.stopPropagation()}>{n.title}</Anchor></Group></Table.Td>
                        <Table.Td><Badge variant="light">{n.kind}</Badge></Table.Td>
                        <Table.Td><Text size="xs" c="dimmed">{n.tags.map((t) => `#${t}`).join(' ')}</Text></Table.Td>
                        <Table.Td><Text size="xs" c="dimmed">{when(n.updated_at)}</Text></Table.Td>
                        {trash && <Table.Td onClick={(e) => e.stopPropagation()}>{trashActions(n)}</Table.Td>}
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Card>
          ) : (
            sections.map(([title, items]) => (
              <div key={title || 'all'}>
                {title && <Group gap="xs" mb="xs">{title === 'Pinned' && <IconPin size={16} />}<Title order={5}>{title}</Title><Badge size="sm" variant="light">{items.length}</Badge></Group>}
                <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
                  {items.map((n) => (
                    <Card key={n.id} padding="sm" radius="md" className="project-card" style={{ cursor: 'pointer', '--accent': `var(--mantine-color-${n.pinned ? 'yellow' : 'brand'}-6)` }} onClick={() => navigate(`/notes/${n.id}`)}>
                      <Stack gap={6} h="100%">
                        <Group justify="space-between" wrap="nowrap" align="flex-start">
                          <Anchor component={Link} to={`/notes/${n.id}`} fw={600} c="inherit" lineClamp={2} onClick={(e) => e.stopPropagation()}>{n.title}</Anchor>
                          <Badge variant="light" size="sm" style={{ flex: 'none' }}>{n.kind}</Badge>
                        </Group>
                        {n.preview && <Text size="sm" c="dimmed" lineClamp={3} style={{ overflowWrap: 'anywhere' }}>{n.preview}</Text>}
                        {!!n.tags.length && <Group gap={4} onClick={(e) => e.stopPropagation()}>{n.tags.map((t) => <Badge key={t} component="button" size="xs" variant="outline" color="gray" style={{ cursor: 'pointer' }} onClick={() => put('tag', t)}>#{t}</Badge>)}</Group>}
                        <Text size="xs" c="dimmed" mt="auto">{n.updated_by === 'admin' ? 'by you' : `by agent ${n.updated_by}`} · {when(n.updated_at)}</Text>
                        {trash && <div onClick={(e) => e.stopPropagation()}>{trashActions(n)}</div>}
                      </Stack>
                    </Card>
                  ))}
                </SimpleGrid>
              </div>
            ))
          )}
        </Stack>
      )}
      {!trash && !!missing.data?.missing?.length && (
        <Card>
          <Text fw={600}>Missing pages</Text>
          <Text size="xs" c="dimmed" mb="xs">Titles your notes link to that no note or entity has yet.</Text>
          <Group gap="xs">
            {missing.data.missing.map((m) => (
              <Button key={m.target} size="compact-sm" variant="default" leftSection={<IconPlus size={14} />} component={Link} to={`/notes/new?${new URLSearchParams({ title: m.target })}`}>
                {m.target} ({m.count})
              </Button>
            ))}
          </Group>
        </Card>
      )}
      <DeleteModal doomed={doomed} queryKey="notes" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
