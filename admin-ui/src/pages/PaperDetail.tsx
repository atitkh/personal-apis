import { Alert, Anchor, Button, Card, Group, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { PaperFiles } from './PaperFiles';
import { deadlineWords, PAPER_STATUSES } from './Papers';
import { EditableText } from './ProjectDetail';
import { ProjectLog } from './ProjectLog';

interface Detail {
  slug: string;
  title: string;
  status: string;
  venue: string | null;
  deadline: string | null;
  days_left: number | null;
  brief: string | null;
  next_step: string | null;
  co_authors: string[];
  tags: string[];
  projects: { slug: string; title?: string }[];
  rev: number;
  updated_at: string;
}
type Patch = Partial<Record<'status' | 'venue' | 'deadline' | 'brief' | 'next_step', string>>;

// Venue and deadline: only what was changed is sent; empty clears.
function Facts({ p, save }: { p: Detail; save: (body: Patch) => Promise<boolean> }) {
  const [draft, setDraft] = useState<Patch>({});
  const [saving, setSaving] = useState(false);
  const venue = draft.venue ?? p.venue ?? '';
  const deadline = draft.deadline ?? p.deadline ?? '';
  const changes: Patch = {};
  if (venue.trim() !== (p.venue ?? '')) changes.venue = venue.trim();
  if (deadline.trim() !== (p.deadline ?? '')) changes.deadline = deadline.trim();
  const dirty = Object.keys(changes).length > 0;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    setSaving(true);
    if (await save(changes)) setDraft({});
    setSaving(false);
  };
  return (
    <Card withBorder>
      <form onSubmit={submit}>
        <Group align="flex-end">
          <TextInput label="Venue" maxLength={120} value={venue} onChange={(e) => { const v = e.currentTarget.value; setDraft((d) => ({ ...d, venue: v })); }} />
          <TextInput label="Deadline" placeholder="YYYY-MM-DD" maxLength={10} value={deadline} onChange={(e) => { const v = e.currentTarget.value; setDraft((d) => ({ ...d, deadline: v })); }} />
          <Button type="submit" loading={saving} disabled={!dirty}>Save</Button>
          {dirty && <Button variant="default" disabled={saving} onClick={() => setDraft({})}>Cancel</Button>}
        </Group>
      </form>
    </Card>
  );
}

function PaperView({ slug }: { slug: string }) {
  const client = useQueryClient();
  const base = `/papers/${encodeURIComponent(slug)}`;
  const paper = useQuery({ queryKey: ['papers', 'detail', slug], queryFn: () => api<Detail>(base) });
  const update = useMutation({
    mutationFn: (body: Patch) => api(base, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['papers'] });
      notifications.show({ color: 'green', message: 'Saved' });
    },
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not save', message: e.message }),
  });
  const save = (body: Patch) => update.mutateAsync(body).then(() => true, () => false);

  const back = <Anchor component={Link} to="/papers" size="sm">Back to the papers</Anchor>;
  if (paper.isLoading) return <Stack><Skeleton h={36} /><Skeleton h={300} /></Stack>;
  if (!paper.data) {
    const gone = paper.error instanceof ApiError && paper.error.status === 404;
    return (
      <Stack>
        <Alert color={gone ? 'gray' : 'red'} title={gone ? 'That paper is gone or never existed.' : 'Could not load the paper'}>{paper.error?.message}</Alert>
        {back}
      </Stack>
    );
  }
  const p = paper.data;

  return (
    <Stack gap="md">
      {back}
      <Group justify="space-between">
        <Title order={2}>{p.title}</Title>
        <Select aria-label="Status" allowDeselect={false} value={p.status} disabled={update.isPending}
          onChange={(v) => { if (v && v !== p.status) update.mutate({ status: v }); }}
          data={PAPER_STATUSES.map(([value, label]) => ({ value, label }))} />
      </Group>
      <Text size="xs" c="dimmed">{p.slug} · revision {p.rev} · edited {new Date(p.updated_at).toLocaleString()}</Text>
      {p.deadline && <Text size="sm">{deadlineWords(p)}</Text>}
      {p.co_authors.length > 0 && <Text size="sm">Co-authors: {p.co_authors.join(', ')}</Text>}
      {p.tags.length > 0 && <Text size="sm" c="dimmed">{p.tags.map((t) => `#${t}`).join(' ')}</Text>}
      {p.projects.length > 0 && (
        <Group gap="xs">
          <Text size="sm">Projects:</Text>
          {p.projects.map((x) => <Anchor key={x.slug} component={Link} to={`/projects/${encodeURIComponent(x.slug)}`} size="sm">{x.title || x.slug}</Anchor>)}
        </Group>
      )}
      <Facts p={p} save={save} />
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <EditableText title="Brief" value={p.brief} max={1500} save={(v) => save({ brief: v })} />
        <EditableText title="Next step" value={p.next_step} max={500} save={(v) => save({ next_step: v })} />
      </SimpleGrid>
      <PaperFiles slug={slug} />
      <ProjectLog slug={slug} domain="papers" />
    </Stack>
  );
}

export function PaperDetail() {
  const { slug = '' } = useParams();
  return <PaperView key={slug} slug={slug} />;
}
