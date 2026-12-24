import { Alert, Anchor, Badge, Button, Grid, Group, Select, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowLeft } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Revision } from '../components/records';
import { Linked } from '../components/notes';
import { PageHeader, SectionCard } from '../components/ui';
import { useDirtyGuard } from '../components/dirty';
import { PaperAdmin, PaperCore } from './PaperEditors';
import { PaperDocs } from './PaperDocs';
import { PaperFiles } from './PaperFiles';
import { OverleafLink, PaperOverleaf } from './PaperOverleaf';
import { PaperPublication, Publication } from './Publications';
import { DeadlineBadge, deadlineWords, PAPER_STATUSES } from './Papers';
import { EditableText, Fact } from './ProjectDetail';
import { ProjectLog } from './ProjectLog';

import { SuggestInput } from '../components/pickers';

interface Detail extends Publication {
  slug: string;
  open_conflicts?: number;
  entity_id?: number | null;
  title: string;
  status: string;
  venue: string | null;
  deadline: string | null;
  days_left: number | null;
  brief: string | null;
  next_step: string | null;
  aliases: string[];
  co_authors: string[];
  tags: string[];
  projects: { slug: string; title?: string }[];
  overleaf?: OverleafLink | null;
  history?: Revision[];
  rev: number;
  updated_at: string;
}
type Patch = Record<string, string | null>;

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
  useDirtyGuard(dirty);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    setSaving(true);
    if (await save(changes)) setDraft({});
    setSaving(false);
  };
  return (
    <form onSubmit={submit}>
      <Stack gap="xs">
        <SuggestInput field="paper_venues" label="Venue" maxLength={120} value={venue} onChange={(v) => setDraft((d) => ({ ...d, venue: v }))} />
        <TextInput label="Deadline" placeholder="YYYY-MM-DD" maxLength={10} value={deadline} onChange={(e) => { const v = e.currentTarget.value; setDraft((d) => ({ ...d, deadline: v })); }} />
        <Group justify="flex-end" gap="xs">
          {dirty && <Button size="xs" variant="default" disabled={saving} onClick={() => setDraft({})}>Cancel</Button>}
          <Button size="xs" type="submit" loading={saving} disabled={!dirty}>Save</Button>
        </Group>
      </Stack>
    </form>
  );
}

function PaperView({ slug }: { slug: string }) {
  const client = useQueryClient();
  const nav = useNavigate();
  const base = `/papers/${encodeURIComponent(slug)}`;
  const paper = useQuery({ queryKey: ['papers', 'detail', slug], queryFn: () => api<Detail>(base), refetchInterval: 30_000, refetchOnWindowFocus: true });
  const update = useMutation({
    mutationFn: (body: Patch) => api(base, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['papers'] });
      notifications.show({ color: 'green', message: 'Saved' });
    },
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not save', message: e.message }),
  });
  const save = (body: Patch) => update.mutateAsync(body).then(() => true, () => false);

  const back = (
    <Anchor component={Link} to="/papers" size="sm" w="fit-content">
      <Group gap={4}><IconArrowLeft size={14} />Back to the papers</Group>
    </Anchor>
  );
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
  const [, statusLabel, statusColor] = PAPER_STATUSES.find(([k]) => k === p.status) ?? [p.status, p.status, 'gray'];

  return (
    <Stack gap="md">
      {back}
      <PageHeader title={p.title}
        badges={<>
          <Badge variant="light" color={statusColor}>{statusLabel}</Badge>
          <Badge variant={p.overleaf?.project_id ? 'light' : 'outline'} color={p.overleaf?.project_id ? 'green' : 'gray'} tt="none">{p.overleaf?.project_id ? 'Overleaf' : 'No Overleaf'}</Badge>
          {!!p.open_conflicts && <Badge variant="light" color="yellow" tt="none">Overleaf conflict{p.open_conflicts > 1 ? ` ×${p.open_conflicts}` : ''}</Badge>}
          {p.venue && <Badge variant="outline" color="gray" tt="none">{p.venue}</Badge>}
          <DeadlineBadge p={p} />
        </>}
        description={`${p.slug} · revision ${p.rev} · edited ${new Date(p.updated_at).toLocaleString()}`}
        actions={
          <Select aria-label="Status" w={140} allowDeselect={false} value={p.status} disabled={update.isPending}
            onChange={(v) => { if (v && v !== p.status) update.mutate({ status: v }); }}
            data={PAPER_STATUSES.map(([value, label]) => ({ value, label }))} />
        } />
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, md: 8 }} style={{ minWidth: 0 }}>
          <Stack gap="md">
            <EditableText title="Brief" value={p.brief} max={1500} save={(v) => save({ brief: v })} />
            <EditableText title="Next step" value={p.next_step} max={500} save={(v) => save({ next_step: v })} />
            <PaperPublication slug={slug} p={p} save={save} />
            <PaperAdmin slug={slug} current={p} history={p.history ?? []} onGone={() => nav('/papers')} />
            <PaperOverleaf key={slug} slug={slug} link={p.overleaf} />
            <ProjectLog slug={slug} domain="papers" />
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 4 }} style={{ minWidth: 0 }}>
          {p.entity_id ? <Text size="sm" mb="xs">Entity: <Anchor component={Link} to={`/entities/${p.entity_id}`}>Open the entity link</Anchor></Text> : null}
          <Linked domain="papers" id={slug} />
          <SectionCard h="auto" title="Facts">
            <Stack gap="sm">
              <Facts p={p} save={save} />
              {p.deadline && <Text size="sm">{deadlineWords(p)}</Text>}
              <PaperCore key={p.rev} slug={slug} p={p} />
              <Fact label="Aliases">
                <Text size="sm" c={p.aliases.length ? undefined : 'dimmed'}>{p.aliases.join(', ') || 'None'}</Text>
              </Fact>
              <Fact label="Co-authors">
                <Text size="sm" c={p.co_authors.length ? undefined : 'dimmed'}>{p.co_authors.join(', ') || 'None'}</Text>
              </Fact>
              <Fact label="Tags">
                {p.tags.length ? <Group gap={4} justify="flex-end">{p.tags.map((t) => <Badge key={t} size="sm" variant="light">{t}</Badge>)}</Group> : <Text size="sm" c="dimmed">None</Text>}
              </Fact>
              <Fact label="Projects">
                {p.projects.length ? (
                  <Stack gap={2} align="flex-end">
                    {p.projects.map((x) => <Anchor key={x.slug} component={Link} to={`/projects/${encodeURIComponent(x.slug)}`} size="sm">{x.title || x.slug}</Anchor>)}
                  </Stack>
                ) : <Text size="sm" c="dimmed">None</Text>}
              </Fact>
            </Stack>
          </SectionCard>
        </Grid.Col>
      </Grid>
      <PaperDocs slug={slug} auto={p.overleaf?.push_mode === 'automatic'} />
      <PaperFiles slug={slug} linked={!!p.overleaf?.project_id} auto={p.overleaf?.push_mode === 'automatic'} />
    </Stack>
  );
}

export function PaperDetail() {
  const { slug = '' } = useParams();
  return <PaperView key={slug} slug={slug} />;
}
