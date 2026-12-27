import { Alert, Anchor, Badge, Box, Button, Card, Checkbox, Group, Loader, Modal, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, TextInput, Textarea, ThemeIcon, Timeline, Title, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconFolder, IconGitPullRequest, IconLayoutKanban, IconList, IconPlus, IconRobot } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { DetailModal } from '../components/DetailModal';
import { PageHeader } from '../components/ui';

// Agent tasks: the admin approves what agents propose, releases a claim, cancels, and adds tasks of its own.
// Task text is untrusted: it is rendered as plain text only (React escapes it), never as HTML or Markdown.
interface LogEntry { id: number; at: string; actor: string; status: string; text: string | null }
interface PullRequest {
  repo: string; number: number; url: string | null; title: string | null; state: 'open' | 'merged' | 'closed'; head: string; base: string | null; additions: number | null; deletions: number | null;
  reviews: number; reviewed_at: string | null; review_url: string | null; new_commits: boolean; opened_at: string | null; merged_at: string | null;
}
interface AgentTask {
  pr?: PullRequest | null;
  handoff?: { done?: string; left?: string; branch?: string; watch?: string; by: string; at: string } | null;
  id: number; title: string; brief: string | null; project_id: number | null; machine_id: number | null; assignee: string | null;
  status: string; claimed_by: string | null; claimed_at: string | null; created_by: string; created_at: string; updated_at: string;
  stale: boolean; result_branch?: string | null; result_commit?: string | null; log?: LogEntry[];
}
interface Project { id: number; slug: string; title?: string | null }
interface Machine { id: number; name: string; slug?: string }

const STATUSES: [string, string][] = [['proposed', 'Proposed'], ['open', 'Open'], ['claimed', 'Claimed'], ['blocked', 'Blocked'], ['done', 'Done'], ['cancelled', 'Cancelled']];
const COLOR: Record<string, string> = { proposed: 'violet', open: 'blue', claimed: 'teal', blocked: 'orange', done: 'green', cancelled: 'gray' };
const WORD = Object.fromEntries(STATUSES);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong.');
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};
const PR_COLOR = { open: 'green', merged: 'violet', closed: 'gray' };
// Finished, with a pull request that still waits: its own column and word
const waitsMerge = (t: AgentTask) => t.status === 'done' && t.pr?.state === 'open';
const colourOf = (t: AgentTask) => (waitsMerge(t) ? 'yellow' : COLOR[t.status] ?? 'gray');
const reviewWord = (p: PullRequest) => (!p.reviews ? 'Not reviewed' : p.new_commits ? 'New commits since review' : 'Reviewed');

function PrBadges({ pr }: { pr: PullRequest }) {
  return (
    <Group gap={6} mt={8}>
      <Badge size="sm" variant="light" color={PR_COLOR[pr.state]} leftSection={<IconGitPullRequest size={12} />} tt="none">#{pr.number} {pr.state}</Badge>
      {pr.state === 'open' && pr.reviews > 0 && <Badge size="sm" variant="light" color={pr.new_commits ? 'orange' : 'yellow'} tt="none">{pr.new_commits ? 'New commits' : 'Reviewed'}</Badge>}
    </Group>
  );
}

function PrPanel({ pr }: { pr: PullRequest }) {
  return (
    <Card withBorder radius="md" padding="sm" shadow="none">
      <Stack gap={8}>
        <Group gap={8} wrap="nowrap">
          <Badge variant="light" color={PR_COLOR[pr.state]}>{pr.state}</Badge>
          <Text size="sm" fw={600}>Pull request #{pr.number}</Text>
          <Text size="xs" c="dimmed" ml="auto" truncate>{pr.head}{pr.base ? ` → ${pr.base}` : ''}</Text>
        </Group>
        <Text size="sm">{pr.title}{pr.additions != null && <Text span c="dimmed"> · +{pr.additions} −{pr.deletions}</Text>}</Text>
        <Group gap={8}>
          <Badge variant="light" color={!pr.reviews ? 'gray' : pr.new_commits ? 'orange' : 'yellow'}>{reviewWord(pr)}</Badge>
          {pr.reviewed_at && <Text size="xs" c="dimmed">{when(pr.reviewed_at)}</Text>}
          {pr.review_url && <Anchor href={pr.review_url} target="_blank" rel="noreferrer" size="sm" ml="auto">Read review</Anchor>}
        </Group>
        {pr.url && <Group justify="flex-end"><Button component="a" href={pr.url} target="_blank" rel="noreferrer" size="compact-md" variant={pr.state === 'open' ? 'filled' : 'default'}>{pr.state === 'open' ? 'Open in Gitea to merge' : 'Open in Gitea'}</Button></Group>}
      </Stack>
    </Card>
  );
}

// The task's history with what happened to its pull request, newest first
function history(t: AgentTask) {
  const rows = (t.log ?? []).map((l) => ({ key: `l${l.id}`, at: l.at, title: WORD[l.status] ?? l.status, by: l.actor as string | null, text: l.text, color: COLOR[l.status] ?? 'gray' }));
  const p = t.pr;
  if (p?.opened_at) rows.push({ key: 'po', at: p.opened_at, title: 'Pull request opened', by: `#${p.number}`, text: null, color: 'green' });
  if (p?.reviewed_at) rows.push({ key: 'pr', at: p.reviewed_at, title: 'Pull request reviewed', by: null, text: null, color: 'yellow' });
  if (p?.merged_at) rows.push({ key: 'pm', at: p.merged_at, title: 'Pull request merged', by: null, text: null, color: 'violet' });
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// The board shows these columns; cancelled tasks only appear in the list view or when filtered to.
const BOARD = ['proposed', 'open', 'claimed', 'blocked', 'done'];
const DONE_SHOWN = 8;

export function AgentTasks() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const selected = params.get('id');
  const [status, setStatus] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [staleOnly, setStaleOnly] = useState(false);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [newProject, setNewProject] = useState<string | null>(null);
  const [newMachine, setNewMachine] = useState<string | null>(null);
  const [assignee, setAssignee] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const qs = new URLSearchParams({ limit: '200' });
  if (status) qs.set('status', status);
  if (projectId) qs.set('project_id', projectId);
  if (staleOnly) qs.set('stale', 'true');

  const list = useQuery({ queryKey: ['agent-tasks', 'list', qs.toString()], queryFn: () => api<{ tasks: AgentTask[] }>(`/agent-tasks?${qs}`) });
  const projects = useQuery({ queryKey: ['agent-task-projects'], queryFn: () => api<{ projects: Project[] }>('/projects?limit=500') });
  const machines = useQuery({ queryKey: ['agent-task-machines'], queryFn: () => api<{ machines: Machine[] }>('/machines?limit=500') });
  const detail = useQuery({ queryKey: ['agent-tasks', 'one', selected], queryFn: () => api<AgentTask>(`/agent-tasks/${selected}`), enabled: !!selected });

  const refresh = () => qc.invalidateQueries({ queryKey: ['agent-tasks'] });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: Record<string, unknown> }) =>
      api<AgentTask>(`/agent-tasks/${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }),
    onSuccess: () => { setNote(''); setError(null); refresh(); },
    onError: (e) => setError(errorText(e)),
  });
  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<AgentTask>('/agent-tasks', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }),
    onSuccess: (t) => {
      setAdding(false); setTitle(''); setBrief(''); setAssignee(''); setNewProject(null); setNewMachine(null); setError(null);
      refresh();
      setParams({ id: String(t.id) });
    },
    onError: (e) => setError(errorText(e)),
  });

  const projectName = (id: number | null) => {
    if (id == null) return '';
    const p = projects.data?.projects.find((x) => x.id === id);
    return p ? (p.title || p.slug) : `#${id}`;
  };
  const machineName = (id: number | null) => (id == null ? '' : machines.data?.machines.find((m) => m.id === id)?.name ?? `#${id}`);
  // Linked when the record is found; plain text while the lists load or the record is gone.
  const projectCell = (id: number | null) => {
    if (id == null) return '—';
    const p = projects.data?.projects.find((x) => x.id === id);
    return p ? <Anchor component={Link} to={`/projects/${encodeURIComponent(p.slug)}`} size="sm" fw={500}>{p.title || p.slug}</Anchor> : projectName(id);
  };
  const machineCell = (id: number | null) => {
    if (id == null) return '—';
    const all = machines.data?.machines ?? [];
    const m = all.find((x) => x.id === id);
    if (!m) return machineName(id);
    const key = m.slug && all.filter((x) => x.slug === m.slug).length === 1 ? m.slug : String(m.id);
    return <Anchor component={Link} to={`/machines/${encodeURIComponent(key)}`} size="sm" fw={500}>{m.name}</Anchor>;
  };
  const projectOptions = (projects.data?.projects ?? []).map((p) => ({ value: String(p.id), label: p.title || p.slug }));
  const machineOptions = (machines.data?.machines ?? []).map((m) => ({ value: String(m.id), label: m.name }));

  const closeTask = () => { setParams({}); setNote(''); setError(null); };
  const current = detail.data;
  const s = current?.status;
  const open = s !== undefined && s !== 'done' && s !== 'cancelled';

  const submitNew = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { title: title.trim() };
    if (brief.trim()) body.brief = brief.trim();
    if (newProject) body.project_id = Number(newProject);
    if (newMachine) body.machine_id = Number(newMachine);
    if (assignee.trim()) body.assignee = assignee.trim();
    create.mutate(body);
  };
  const run = (path: string, body: Record<string, unknown> = {}) => act.mutate({ path, body });
  const cancelTask = () => { if (current && window.confirm('Cancel this task? It cannot be reopened.')) run(`${current.id}/cancel`, { text: note }); };

  const tasks = list.data?.tasks ?? [];
  // With no status filter the finished tasks that wait for a merge stand apart from the done ones
  const byStatus = (st: string) => tasks.filter((t) => (st === 'to_merge' ? waitsMerge(t) : t.status === st && (status !== null || !waitsMerge(t)))).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const waiting = tasks.filter((t) => t.status === 'proposed').length;
  const columns = status ? [status] : tasks.some(waitsMerge) ? [...BOARD.slice(0, -1), 'to_merge', 'done'] : BOARD;

  const TaskCard = ({ t }: { t: AgentTask }) => (
    <UnstyledButton onClick={() => setParams({ id: String(t.id) })} className="task-card" style={{ display: 'block', width: '100%', textAlign: 'left' }}>
      <Card padding="sm" style={{ borderLeft: `3px solid var(--mantine-color-${colourOf(t)}-6)` }}>
        <Text size="sm" fw={600} lineClamp={2}>{t.title}</Text>
        <Group gap={8} mt={6} wrap="wrap">
          <Text size="xs" c="dimmed">#{t.id}</Text>
          {t.project_id != null && <Badge size="xs" variant="light" color="gray" leftSection={<IconFolder size={10} />} tt="none">{projectName(t.project_id)}</Badge>}
          {t.stale && <Badge size="xs" color="red" variant="filled" leftSection={<IconAlertTriangle size={10} />}>Stale</Badge>}
        </Group>
        <Group justify="space-between" mt={8} gap={4}>
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            {(t.claimed_by || t.assignee) && (
              <Badge size="sm" variant="outline" color="gray" tt="none" leftSection={<IconRobot size={12} />}>{t.claimed_by || t.assignee}</Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{ago(t.updated_at)}</Text>
        </Group>
        {t.pr && <PrBadges pr={t.pr} />}
        {t.status === 'proposed' && (
          <Button mt={8} size="compact-sm" fullWidth leftSection={<IconCheck size={14} />} loading={act.isPending && act.variables?.path === `${t.id}/approve`}
            onClick={(e) => { e.stopPropagation(); run(`${t.id}/approve`); }}>
            Approve
          </Button>
        )}
      </Card>
    </UnstyledButton>
  );

  return (
    <Stack gap="md">
      <PageHeader
        title="Agent tasks"
        description={waiting > 0 ? `${waiting} waiting for your approval. Task text is shown as plain text.` : 'Work the agents propose or you add. Task text is shown as plain text.'}
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => { setAdding(true); setError(null); }}>New task</Button>}
      />

      <Group align="flex-end" wrap="wrap" justify="space-between">
        <Group align="flex-end" wrap="wrap">
          <Select label="Status" placeholder="All" clearable data={STATUSES.map(([value, label]) => ({ value, label }))} value={status} onChange={setStatus} w={170} />
          <Select label="Project" placeholder="All" clearable searchable data={projectOptions} value={projectId} onChange={setProjectId} w={220} />
          <Checkbox label="Stale claims only" checked={staleOnly} onChange={(e) => setStaleOnly(e.currentTarget.checked)} mb={6} />
        </Group>
        <SegmentedControl value={view} onChange={(v) => setView(v as 'board' | 'list')}
          data={[{ value: 'board', label: <Group gap={6} wrap="nowrap"><IconLayoutKanban size={16} />Board</Group> }, { value: 'list', label: <Group gap={6} wrap="nowrap"><IconList size={16} />List</Group> }]} />
      </Group>

      {error && !selected && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      {list.isError && <Alert color="red">Could not load agent tasks.</Alert>}
      {list.isPending && <Group justify="center" p="xl"><Loader size="sm" /></Group>}
      {list.data && tasks.length === 0 && <Text c="dimmed">No agent tasks match.</Text>}

      {list.data && tasks.length > 0 && view === 'board' && (
        <ScrollArea type="auto" offsetScrollbars>
          <Group align="flex-start" wrap="nowrap" gap="sm" pb="xs">
            {columns.map((st) => {
              const all = byStatus(st);
              const shown = st === 'done' && !status ? all.slice(0, DONE_SHOWN) : all;
              return (
                <Box key={st} miw={columns.length > 5 ? 146 : 168} style={{ flex: '1 1 0' }}>
                  <Group justify="space-between" mb="xs" px={4}>
                    <Group gap={8}>
                      <Box w={10} h={10} style={{ borderRadius: '50%', background: `var(--mantine-color-${COLOR[st] ?? 'yellow'}-6)` }} />
                      <Text fw={600} size="sm">{WORD[st] ?? 'To merge'}</Text>
                    </Group>
                    <Badge variant="light" color={COLOR[st] ?? 'yellow'} circle={all.length < 10}>{all.length}</Badge>
                  </Group>
                  <Stack gap="xs" p="xs" style={{ background: 'var(--mantine-color-default-hover)', borderRadius: 'var(--mantine-radius-lg)', minHeight: 90 }}>
                    {shown.length === 0 && <Text size="xs" c="dimmed" ta="center" py="md">Nothing here</Text>}
                    {shown.map((t) => <TaskCard key={t.id} t={t} />)}
                    {all.length > shown.length && (
                      <Button variant="subtle" size="compact-sm" onClick={() => { setStatus(st); }}>Show all {all.length}</Button>
                    )}
                  </Stack>
                </Box>
              );
            })}
          </Group>
        </ScrollArea>
      )}

      {list.data && tasks.length > 0 && view === 'list' && (
        <Card withBorder p={0}>
          <Table.ScrollContainer minWidth={640}>
            <Table highlightOnHover verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr><Table.Th>Task</Table.Th><Table.Th>Status</Table.Th><Table.Th>Project</Table.Th><Table.Th>Assignee</Table.Th><Table.Th>Updated</Table.Th></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {tasks.map((t) => (
                  <Table.Tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => setParams({ id: String(t.id) })}>
                    <Table.Td>
                      <Text size="sm" fw={500}>{t.title}</Text>
                      <Text size="xs" c="dimmed">#{t.id}{t.claimed_by ? ` · claimed by ${t.claimed_by}` : ''}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Group gap={6}>
                        <Badge variant="light" color={colourOf(t)}>{waitsMerge(t) ? 'To merge' : WORD[t.status] ?? t.status}</Badge>
                        {t.stale && <Badge color="red" variant="filled" leftSection={<IconAlertTriangle size={12} />}>Stale</Badge>}
                      </Group>
                    </Table.Td>
                    <Table.Td><Text size="sm">{projectName(t.project_id)}</Text></Table.Td>
                    <Table.Td><Text size="sm">{t.assignee ?? ''}</Text></Table.Td>
                    <Table.Td><Text size="sm" c="dimmed">{when(t.updated_at)}</Text></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Card>
      )}

      <Modal opened={adding} onClose={() => setAdding(false)} title="New agent task" radius="lg">
        <form onSubmit={submitNew}>
          <Stack gap="sm">
            <TextInput label="Title" required maxLength={160} value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
            <Textarea label="Brief" maxLength={4000} autosize minRows={3} value={brief} onChange={(e) => setBrief(e.currentTarget.value)} />
            <Select label="Project" placeholder="None" clearable searchable data={projectOptions} value={newProject} onChange={setNewProject} />
            <Select label="Machine" placeholder="None" clearable searchable data={machineOptions} value={newMachine} onChange={setNewMachine} />
            <TextInput label="Assignee" description="Optional. Only the agent with this name may claim the task." maxLength={60} value={assignee} onChange={(e) => setAssignee(e.currentTarget.value)} />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setAdding(false)}>Cancel</Button>
              <Button type="submit" loading={create.isPending} disabled={!title.trim()}>Add task</Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      {selected && (
        <DetailModal onClose={closeTask} title={current ? `Task #${current.id}` : 'Task'} size="min(980px, 94vw)">
          {detail.isError && <Alert color="red">Could not load this task.</Alert>}
          {!current && !detail.isError && <Group justify="center" p="xl"><Loader size="sm" /></Group>}
          {current && (
            <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
              <Stack gap="md">
                <Group gap={6}>
                  <Badge size="lg" variant="light" color={colourOf(current)}>{waitsMerge(current) ? 'To merge' : WORD[current.status] ?? current.status}</Badge>
                  {current.stale && <Badge size="lg" color="red" variant="filled" leftSection={<IconAlertTriangle size={14} />}>Stale claim</Badge>}
                </Group>
                <Title order={3} fz={22} lh={1.25}>{current.title}</Title>
                {current.brief && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{current.brief}</Text>}

                <SimpleGrid cols={2} spacing="xs" verticalSpacing="xs">
                  {([['Project', projectCell(current.project_id)], ['Machine', machineCell(current.machine_id)], ['Assignee', current.assignee || 'anyone'], ['Claimed by', current.claimed_by || '—'], ['Created', `${current.created_by} · ${when(current.created_at)}`]] as const).map(([k, v]) => (
                    <Card key={k} padding="xs" radius="md" withBorder shadow="none">
                      <Text size="xs" c="dimmed">{k}</Text>
                      <Text size="sm" fw={500} lineClamp={2}>{v}</Text>
                    </Card>
                  ))}
                </SimpleGrid>

                {(current.result_commit || current.result_branch) && (
                  <Text size="sm" c="dimmed">Result: {current.result_branch ? `branch ${current.result_branch}` : ''}{current.result_commit ? ` · commit ${current.result_commit}` : ''}</Text>
                )}

                {current.pr && <PrPanel pr={current.pr} />}

                {error && <Alert color="red">{error}</Alert>}
                <Textarea label="Note or reason" description="Used for notes, releases and cancellations." maxLength={2000} autosize minRows={2} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
                <Group>
                  {s === 'proposed' && <Button loading={act.isPending} onClick={() => run(`${current.id}/approve`)}>Approve</Button>}
                  {(s === 'claimed' || s === 'blocked') && <Button variant="default" loading={act.isPending} onClick={() => run(`${current.id}/release`, { text: note })}>Release</Button>}
                  {open && <Button variant="light" loading={act.isPending} disabled={!note.trim()} onClick={() => run(`${current.id}/note`, { text: note })}>Add note</Button>}
                  {open && <Button color="red" variant="subtle" loading={act.isPending} onClick={cancelTask}>Cancel task</Button>}
                </Group>
              </Stack>

              <Stack gap="md">
                <Title order={5}>History</Title>
                {current.handoff && (
                  <Alert color="blue" title={`Handoff from ${current.handoff.by}, ${when(current.handoff.at)}`}>
                    {([['Done', current.handoff.done], ['Left', current.handoff.left], ['Branch', current.handoff.branch], ['Watch out', current.handoff.watch]] as const)
                      .filter(([, v]) => v).map(([label, v]) => <Text key={label} size="sm"><b>{label}:</b> {v}</Text>)}
                  </Alert>
                )}
                <Timeline active={history(current).length} bulletSize={22} lineWidth={2}>
                  {history(current).map((l) => (
                    <Timeline.Item key={l.key} color={l.color}
                      bullet={<ThemeIcon size={22} radius="xl" color={l.color} variant="filled"><IconCheck size={12} /></ThemeIcon>}
                      title={<Text size="sm" fw={600}>{l.title}</Text>}>
                      <Text size="xs" c="dimmed">{l.by ? `${l.by} · ` : ''}{when(l.at)}</Text>
                      {l.text && <Text size="sm" mt={4} style={{ whiteSpace: 'pre-wrap' }}>{l.text}</Text>}
                    </Timeline.Item>
                  ))}
                </Timeline>
              </Stack>
            </SimpleGrid>
          )}
        </DetailModal>
      )}
    </Stack>
  );
}
