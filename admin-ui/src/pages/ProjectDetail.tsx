import { ActionIcon, Alert, Anchor, Badge, Box, Button, Card, Code, CopyButton, Grid, Group, List, Modal, Select, SimpleGrid, Skeleton, Stack, Text, Textarea, Title, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowLeft, IconCheck, IconCopy, IconExternalLink, IconGitBranch, IconRefresh } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { PageHeader, SectionCard } from '../components/ui';
import { guard, useDirtyGuard } from '../components/dirty';
import { ProjectLog } from './ProjectLog';
import { ListEditors, MarkdownEditor, ProjectAdmin, PublishControl } from './ProjectEditors';
import { Revision } from '../components/records';
import { useNavigate } from 'react-router-dom';
import { STATUSES } from './Projects';
import { ActivityPanel, Activity } from './ProjectTools';
import { PublicFields } from './ProjectPublic';

interface Detail {
  id?: number;
  aliases?: string[];
  slug: string;
  title: string;
  status: string;
  published: number;
  rev: number;
  updated_at: string;
  brief: string | null;
  next_step: string | null;
  summary: string | null;
  gotchas: string | null;
  notes_md?: string | null;
  page_md?: string | null;
  history?: Revision[];
  repos: { url: string; host?: string | null; owner?: string | null; name?: string | null; role?: string | null }[];
  locations: { host: string; path: string; note?: string | null }[];
  deployments: { host?: string | null; url?: string | null; port?: number | null; container?: string | null; note?: string | null }[];
  commands: { label: string; command: string }[];
  categories: string[] | null;
  date_text: string | null; doi: string | null; image: string | null; video: string | null; links: string[] | null;
  tech: string[] | null;
  activity?: Activity;
}
type Field = 'status' | 'brief' | 'next_step' | 'summary' | 'gotchas' | 'notes_md' | 'page_md';
type Patch = Record<string, unknown>;
interface Finding {
  label: string;
  field: string;
  excerpt: string;
}

const isWeb = (u?: string | null): u is string => !!u && /^https?:\/\//i.test(u);

function Copy({ value }: { value: string }) {
  return (
    <CopyButton value={value}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}>
          <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} onClick={copy} aria-label={`Copy ${value}`}>
            {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

const Address = ({ url }: { url: string }) =>
  isWeb(url) ? <Anchor href={url} target="_blank" rel="noreferrer" size="sm">{url}</Anchor> : <Text size="sm" span>{url}</Text>;

function Row({ children, copy }: { children: ReactNode; copy?: string | null }) {
  return (
    <Group gap="xs" wrap="nowrap" justify="space-between">
      <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</div>
      {copy ? <Copy value={copy} /> : null}
    </Group>
  );
}

// A side card holding one list, with a quiet "None" when it is empty.
function Block({ title, empty, children }: { title: string; empty: boolean; children: ReactNode }) {
  return (
    <SectionCard h="auto" title={title}>
      {empty ? <Text size="sm" c="dimmed">None</Text> : <Stack gap="sm">{children}</Stack>}
    </SectionCard>
  );
}

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md">
    <Text size="sm" c="dimmed">{label}</Text>
    <Box ta="right" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Box>
  </Group>
);

// One text field with its own Save, so a save sends only what was edited.
export function EditableText({ title, value, max, save }: { title: string; value: string | null; max: number; save: (v: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useDirtyGuard(draft !== null && draft.trim() !== (value ?? ''));
  const commit = async () => {
    if (draft === null) return;
    setSaving(true);
    if (await save(draft.trim())) setDraft(null);
    setSaving(false);
  };
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Title order={5}>{title}</Title>
        {draft === null && <Button size="compact-sm" variant="subtle" onClick={() => setDraft(value ?? '')}>Edit</Button>}
      </Group>
      {draft === null ? (
        <Text size="sm" c={value ? undefined : 'dimmed'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value || 'Not written yet'}</Text>
      ) : (
        <Stack gap="xs">
          <Textarea aria-label={title} autosize minRows={2} maxLength={max} autoFocus value={draft} onChange={(e) => setDraft(e.currentTarget.value)} />
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={() => guard(() => setDraft(null), 'Leave without saving?')}>Cancel</Button>
            <Button size="xs" loading={saving} disabled={draft.trim() === (value ?? '')} onClick={commit}>Save</Button>
          </Group>
        </Stack>
      )}
    </Card>
  );
}

function ProjectView({ slug }: { slug: string }) {
  const client = useQueryClient();
  const nav = useNavigate();
  const base = `/projects/${encodeURIComponent(slug)}`;
  const project = useQuery({ queryKey: ['projects', 'detail', slug], queryFn: () => api<Detail>(base) });
  const refreshGitea = useMutation({
    mutationFn: () => api(`${base}/refresh`, { method: 'POST', body: '{}' }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Commit activity refreshed from Gitea' }); client.invalidateQueries({ queryKey: ['projects'] }); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not refresh', message: e instanceof Error ? e.message : 'Something went wrong.' }),
  });
  // A save the public-text check held back, waiting for the answer.
  const [held, setHeld] = useState<{ findings: Finding[]; answer: (go: boolean) => void } | null>(null);

  const update = useMutation({
    mutationFn: async (body: Patch): Promise<boolean> => {
      const send = (extra: { confirm?: true }) => api(base, { method: 'PATCH', body: JSON.stringify({ ...body, ...extra }) });
      try {
        await send({});
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409 || e.data.code !== 'lint') throw e;
        const go = await new Promise<boolean>((answer) => setHeld({ findings: (e.data.findings ?? []) as Finding[], answer }));
        setHeld(null);
        if (!go) return false;
        await send({ confirm: true });
      }
      return true;
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await client.invalidateQueries({ queryKey: ['projects'] });
      notifications.show({ color: 'green', message: 'Saved' });
    },
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not save', message: e.message }),
  });
  const saveBody = (body: Patch) => update.mutateAsync(body).catch(() => false);
  const save = (field: Field) => (value: string) => update.mutateAsync({ [field]: value }).catch(() => false);

  const back = (
    <Anchor component={Link} to="/projects" size="sm" w="fit-content">
      <Group gap={4}><IconArrowLeft size={14} />Back to the projects</Group>
    </Anchor>
  );
  if (project.isLoading) return <Stack><Skeleton h={36} /><Skeleton h={300} /></Stack>;
  if (!project.data) {
    const gone = project.error instanceof ApiError && project.error.status === 404;
    return (
      <Stack>
        <Alert color={gone ? 'gray' : 'red'} title={gone ? 'That project is gone or never existed.' : 'Could not load the project'}>{project.error?.message}</Alert>
        {back}
      </Stack>
    );
  }
  const p = project.data;
  const cats = p.categories ?? [];
  const tech = p.tech ?? [];
  const [, statusLabel, statusColor] = STATUSES.find(([k]) => k === p.status) ?? [p.status, p.status, 'gray'];
  const repo = p.repos.map((r) => r.url).find(isWeb);
  const repos = p.activity?.repos ?? [];
  const site = p.deployments.map((d) => d.url).find(isWeb);

  return (
    <Stack gap="md">
      {back}
      <PageHeader title={p.title}
        badges={<>
          <Badge variant="light" color={statusColor}>{statusLabel}</Badge>
          <Badge variant="outline" color={p.published ? 'green' : 'gray'}>{p.published ? 'Published' : 'Private'}</Badge>
        </>}
        description={`${p.slug}${p.aliases?.length ? ` · also ${p.aliases.join(', ')}` : ''} · revision ${p.rev} · edited ${new Date(p.updated_at).toLocaleString()}`}
        actions={
          <Group gap="xs">
            {repo && <Button component="a" href={repo} target="_blank" rel="noreferrer" variant="default" leftSection={<IconGitBranch size={16} />}>Repo</Button>}
            {repo && <Button variant="default" leftSection={<IconRefresh size={16} />} loading={refreshGitea.isPending} onClick={() => refreshGitea.mutate()}>Refresh commits</Button>}
            {site && <Button component="a" href={site} target="_blank" rel="noreferrer" variant="default" leftSection={<IconExternalLink size={16} />}>Open site</Button>}
            <PublishControl base={base} published={!!p.published} onDone={() => client.invalidateQueries({ queryKey: ['projects'] })} />
            <ProjectAdmin slug={slug} current={p} history={p.history ?? []} onGone={() => nav('/projects')} />
            <Select aria-label="Status" w={140} allowDeselect={false} value={p.status} disabled={update.isPending}
              onChange={(v) => { if (v && v !== p.status) update.mutate({ status: v }); }}
              data={STATUSES.map(([value, label]) => ({ value, label }))} />
          </Group>
        } />
      <Card padding="lg">
        <Stack gap="md">
          {(p.summary || cats.length > 0 || tech.length > 0) && (
            <Stack gap={8}>
              {p.summary && <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{p.summary}</Text>}
              <Group gap={6}>
                {tech.map((t) => <Badge key={`t${t}`} size="sm" variant="light" tt="none">{t}</Badge>)}
                {cats.map((c) => <Badge key={`c${c}`} size="sm" variant="outline" color="gray" tt="none">{c}</Badge>)}
              </Group>
            </Stack>
          )}
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
            {([
              ['Commits, 30 days', repos.length ? String(repos.reduce((n, r) => n + (r.commit_count_30d ?? 0), 0)) : '–'],
              ['Open PRs and issues', repos.length ? String(repos.reduce((n, r) => n + (r.open_prs ?? 0) + (r.open_issues ?? 0), 0)) : '–'],
              ['Latest tag', repos.map((r) => r.latest_tag).find(Boolean) ?? 'None'],
              ['Repos / locations', `${p.repos.length} / ${p.locations.length}`],
            ] as [string, string][]).map(([label, value]) => (
              <Box key={label}>
                <Text fw={700} fz={22} lh={1.1} style={{ overflowWrap: 'anywhere' }}>{value}</Text>
                <Text size="xs" c="dimmed">{label}</Text>
              </Box>
            ))}
          </SimpleGrid>
        </Stack>
      </Card>
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, md: 8 }} style={{ minWidth: 0 }}>
          <Stack gap="md">
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <EditableText title="Brief" value={p.brief} max={1500} save={save('brief')} />
              <EditableText title="Next step" value={p.next_step} max={500} save={save('next_step')} />
            </SimpleGrid>
            <ProjectLog slug={slug} />
            <EditableText title="Summary" value={p.summary} max={2000} save={save('summary')} />
            <EditableText title="Gotchas" value={p.gotchas} max={4000} save={save('gotchas')} />
            <MarkdownEditor title="Working notes (markdown)" value={p.notes_md ?? null} max={100000} save={save('notes_md')} />
            <PublicFields p={p} save={saveBody} />
            <MarkdownEditor title="Public page (markdown)" value={p.page_md ?? null} max={100000} save={save('page_md')} />
            <ListEditors p={p} save={saveBody} />
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 4 }} style={{ minWidth: 0 }}>
          <Stack gap="md">
            <SectionCard h="auto" title="Facts">
              <Stack gap="xs">
                <Fact label="Status"><Text size="sm">{statusLabel}</Text></Fact>
                <Fact label="Visibility"><Text size="sm">{p.published ? 'Published' : 'Private'}</Text></Fact>
                <Fact label="Categories">
                  {cats.length ? <Group gap={4} justify="flex-end">{cats.map((c) => <Badge key={c} size="sm" variant="outline" color="gray">{c}</Badge>)}</Group> : <Text size="sm" c="dimmed">None</Text>}
                </Fact>
                <Fact label="Tech">
                  {tech.length ? <Group gap={4} justify="flex-end">{tech.map((t) => <Badge key={t} size="sm" variant="light">{t}</Badge>)}</Group> : <Text size="sm" c="dimmed">None</Text>}
                </Fact>
              </Stack>
            </SectionCard>
            <ActivityPanel slug={slug} activity={p.activity} />
            <Block title="Repos" empty={!p.repos.length}>
              {p.repos.map((r, i) => (
                <Row key={i} copy={r.url}>
                  <Address url={r.url} />
                  {r.role && <Text size="xs" c="dimmed">{r.role}</Text>}
                </Row>
              ))}
            </Block>
            <Block title="Locations" empty={!p.locations.length}>
              {p.locations.map((l, i) => (
                <Row key={i} copy={l.path}>
                  <Text size="sm"><Anchor component={Link} to={`/machines/${encodeURIComponent(l.host)}`}>{l.host}</Anchor>: <Code>{l.path}</Code></Text>
                  {l.note && <Text size="xs" c="dimmed">{l.note}</Text>}
                </Row>
              ))}
            </Block>
            <Block title="Deployments" empty={!p.deployments.length}>
              {p.deployments.map((d, i) => (
                <Row key={i} copy={d.url}>
                  <Text size="sm">{d.host && <Anchor component={Link} to={`/machines/${encodeURIComponent(d.host)}`}>{d.host}</Anchor>}{d.host && (d.container || d.port) ? ' · ' : ''}{[d.container, d.port ? `port ${d.port}` : null].filter(Boolean).join(' · ')}</Text>
                  {d.url && <Address url={d.url} />}
                  {d.note && <Text size="xs" c="dimmed">{d.note}</Text>}
                </Row>
              ))}
            </Block>
            <Block title="Commands" empty={!p.commands.length}>
              {p.commands.map((c, i) => (
                <Row key={i} copy={c.command}>
                  <Text size="sm">{c.label}</Text>
                  <Code block>{c.command}</Code>
                </Row>
              ))}
            </Block>
            <ProjectAgentTasks projectId={p.id} />
          </Stack>
        </Grid.Col>
      </Grid>
      <Modal opened={!!held} onClose={() => held?.answer(false)} title="Check the public text">
        <Stack gap="sm">
          <Text size="sm">These look private and this text can be shown publicly.</Text>
          <List size="sm">
            {held?.findings.map((f, i) => <List.Item key={i}>{f.label} in {f.field}: {f.excerpt}</List.Item>)}
          </List>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => held?.answer(false)}>Cancel</Button>
            <Button color="orange" onClick={() => held?.answer(true)}>Save anyway</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

type AgentTaskRow = { id: number; title: string; status: string };
const ACTIVE_TASK_STATUSES = ['proposed', 'open', 'claimed', 'blocked'];

// Agent tasks on this project that are not done or cancelled. Titles are text (React escapes them) and open the task window.
function ProjectAgentTasks({ projectId }: { projectId?: number }) {
  const tasks = useQuery({
    queryKey: ['agent-tasks', 'project', projectId],
    queryFn: () => api<{ tasks: AgentTaskRow[] }>(`/agent-tasks?project_id=${projectId}&limit=200`),
    enabled: projectId != null,
  });
  const active = (tasks.data?.tasks ?? []).filter((t) => ACTIVE_TASK_STATUSES.includes(t.status));
  return (
    <SectionCard h="auto" title="Agent tasks">
      {tasks.isError && <Text size="sm" c="red">Could not load agent tasks.</Text>}
      {!tasks.isError && !tasks.isLoading && active.length === 0 && <Text size="sm" c="dimmed">None</Text>}
      <Stack gap="xs">
        {active.map((t) => (
          <Text key={t.id} size="sm"><Anchor component={Link} to={`/agent-tasks?id=${t.id}`} c="inherit" underline="hover">{t.title}</Anchor> <Text span size="xs" c="dimmed">· {t.status}</Text></Text>
        ))}
      </Stack>
      <Anchor component={Link} to="/agent-tasks" size="sm">All agent tasks</Anchor>
    </SectionCard>
  );
}

export function ProjectDetail() {
  const { slug = '' } = useParams();
  return <ProjectView key={slug} slug={slug} />;
}
