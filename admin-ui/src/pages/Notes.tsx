import { Anchor, Badge, Button, Card, Chip, Group, Skeleton, Stack, Text, TextInput } from '@mantine/core';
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
          {!!tags.length && <Group gap={6}>{tags.map((t) => <Chip key={t.tag} size="xs" variant="light" checked={tag === t.tag} onChange={() => put('tag', tag === t.tag ? '' : t.tag)}>#{t.tag}</Chip>)}</Group>}
        </Stack>
      )}
      {error && <Text c="red" role="alert">{(error as Error).message}</Text>}
      {list.isLoading ? <Skeleton h={200} /> : !rows.length ? (
        <Card><EmptyState icon={IconNotes}>{trash ? 'The trash is empty.' : kind || tag || q || pinned ? 'No note matches. Try other words, or clear the filters.' : 'No notes yet.'}</EmptyState></Card>
      ) : (
        <Stack gap="xs">
          <Text size="xs" c="dimmed">{trash ? `${list.data?.total} note(s) in the trash` : `${rows.length} of ${f?.total ?? rows.length} notes`}</Text>
          {rows.map((n) => (
            <Card key={n.id} padding="sm">
              <Group justify="space-between" wrap="nowrap" align="flex-start">
                <Stack gap={4} style={{ minWidth: 0 }}>
                  <Group gap={6}>
                    {n.pinned && <IconPin size={14} aria-label="Pinned" />}
                    <Anchor component={Link} to={`/notes/${n.id}`} fw={600}>{n.title}</Anchor>
                    <Badge variant="light">{n.kind}</Badge>
                    {n.tags.map((t) => <Badge key={t} component="button" variant="outline" color="gray" style={{ cursor: 'pointer' }} onClick={() => put('tag', t)}>#{t}</Badge>)}
                  </Group>
                  {n.preview && <Text size="sm" c="dimmed" lineClamp={2}>{n.preview}</Text>}
                  <Text size="xs" c="dimmed">{n.updated_by === 'admin' ? 'by you' : `by agent ${n.updated_by}`} · {when(n.updated_at)}</Text>
                </Stack>
                {trash && (
                  <Group gap={4} wrap="nowrap">
                    <Button size="compact-xs" variant="light" onClick={() => act(() => api(`/notes/${n.id}/untrash`, { method: 'POST' }), 'Note put back')}>Put back</Button>
                    <Button size="compact-xs" variant="subtle" color="red" onClick={async () => { const d = await purgeNote(n.id); if (d) setDoomed({ ...d, after: () => {} }); }}>Delete permanently</Button>
                  </Group>
                )}
              </Group>
            </Card>
          ))}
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
