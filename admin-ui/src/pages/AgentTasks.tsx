import { Alert, Badge, Button, Card, Checkbox, Drawer, Group, Modal, Select, Stack, Table, Text, TextInput, Textarea, Title } from '@mantine/core';
import { IconAlertTriangle, IconPlus } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';

// Agent tasks: the admin approves what agents propose, releases a claim, cancels, and adds tasks of its own.
// Task text is untrusted: it is rendered as plain text only (React escapes it), never as HTML or Markdown.
interface LogEntry { id: number; at: string; actor: string; status: string; text: string | null }
interface AgentTask {
  handoff?: { done?: string; left?: string; branch?: string; watch?: string; by: string; at: string } | null;
  id: number; title: string; brief: string | null; project_id: number | null; machine_id: number | null; assignee: string | null;
  status: string; claimed_by: string | null; claimed_at: string | null; created_by: string; created_at: string; updated_at: string;
  stale: boolean; result_branch?: string | null; result_commit?: string | null; log?: LogEntry[];
}
interface Project { id: number; slug: string; title?: string | null }
interface Machine { id: number; name: string }

const STATUSES: [string, string][] = [['proposed', 'Proposed'], ['open', 'Open'], ['claimed', 'Claimed'], ['blocked', 'Blocked'], ['done', 'Done'], ['cancelled', 'Cancelled']];
const COLOR: Record<string, string> = { proposed: 'violet', open: 'blue', claimed: 'teal', blocked: 'orange', done: 'green', cancelled: 'gray' };
const WORD = Object.fromEntries(STATUSES);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong.');
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export function AgentTasks() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const selected = params.get('id');
  const [status, setStatus] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [staleOnly, setStaleOnly] = useState(false);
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

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>Agent tasks</Title>
          <Text c="dimmed" size="sm">Work the agents propose or the admin adds. Task text is shown as plain text.</Text>
        </div>
        <Button leftSection={<IconPlus size={16} />} onClick={() => { setAdding(true); setError(null); }}>New task</Button>
      </Group>

      <Group align="flex-end" wrap="wrap">
        <Select label="Status" placeholder="All" clearable data={STATUSES.map(([value, label]) => ({ value, label }))} value={status} onChange={setStatus} w={180} />
        <Select label="Project" placeholder="All" clearable searchable data={projectOptions} value={projectId} onChange={setProjectId} w={240} />
        <Checkbox label="Stale claims only" checked={staleOnly} onChange={(e) => setStaleOnly(e.currentTarget.checked)} mb={6} />
      </Group>

      {list.isError && <Alert color="red">Could not load agent tasks.</Alert>}
      {list.data && list.data.tasks.length === 0 && <Text c="dimmed">No agent tasks match.</Text>}
      {list.data && list.data.tasks.length > 0 && (
        <Card withBorder p={0}>
          <Table.ScrollContainer minWidth={640}>
            <Table highlightOnHover verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr><Table.Th>Task</Table.Th><Table.Th>Status</Table.Th><Table.Th>Project</Table.Th><Table.Th>Assignee</Table.Th><Table.Th>Updated</Table.Th></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.data.tasks.map((t) => (
                  <Table.Tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => setParams({ id: String(t.id) })}>
                    <Table.Td>
                      <Text size="sm" fw={500}>{t.title}</Text>
                      <Text size="xs" c="dimmed">#{t.id}{t.claimed_by ? ` · claimed by ${t.claimed_by}` : ''}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Group gap={6}>
                        <Badge variant="light" color={COLOR[t.status] ?? 'gray'}>{WORD[t.status] ?? t.status}</Badge>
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

      <Modal opened={adding} onClose={() => setAdding(false)} title="New agent task">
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

      <Drawer opened={!!selected} onClose={closeTask} position="right" size="lg" title={current ? `Task #${current.id}` : 'Task'}>
        {detail.isError && <Alert color="red">Could not load this task.</Alert>}
        {!current && !detail.isError && <Text c="dimmed">Loading…</Text>}
        {current && (
          <Stack gap="md">
            <Group gap={6}>
              <Badge variant="light" color={COLOR[current.status] ?? 'gray'}>{WORD[current.status] ?? current.status}</Badge>
              {current.stale && <Badge color="red" variant="filled" leftSection={<IconAlertTriangle size={12} />}>Stale</Badge>}
            </Group>
            <Text fw={600}>{current.title}</Text>
            {current.brief && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{current.brief}</Text>}
            <Table withRowBorders={false} verticalSpacing={4}>
              <Table.Tbody>
                <Table.Tr><Table.Td c="dimmed">Project</Table.Td><Table.Td>{projectName(current.project_id) || '—'}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">Machine</Table.Td><Table.Td>{machineName(current.machine_id) || '—'}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">Assignee</Table.Td><Table.Td>{current.assignee || 'anyone'}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">Claimed by</Table.Td><Table.Td>{current.claimed_by || '—'}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">Created</Table.Td><Table.Td>{current.created_by} · {when(current.created_at)}</Table.Td></Table.Tr>
              </Table.Tbody>
            </Table>

            {error && <Alert color="red">{error}</Alert>}
            <Textarea label="Note or reason" description="Used for notes, releases and cancellations." maxLength={2000} autosize minRows={2} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Group>
              {s === 'proposed' && <Button loading={act.isPending} onClick={() => run(`${current.id}/approve`)}>Approve</Button>}
              {(s === 'claimed' || s === 'blocked') && <Button variant="default" loading={act.isPending} onClick={() => run(`${current.id}/release`, { text: note })}>Release</Button>}
              {open && <Button variant="light" loading={act.isPending} disabled={!note.trim()} onClick={() => run(`${current.id}/note`, { text: note })}>Add note</Button>}
              {open && <Button color="red" variant="light" loading={act.isPending} onClick={cancelTask}>Cancel task</Button>}
            </Group>

            <Text fw={600} size="sm" mt="sm">Log</Text>
            {current.handoff && (
              <Alert color="blue" title={`Handoff from ${current.handoff.by}, ${when(current.handoff.at)}`}>
                {([['Done', current.handoff.done], ['Left', current.handoff.left], ['Branch', current.handoff.branch], ['Watch out', current.handoff.watch]] as const)
                  .filter(([, v]) => v).map(([label, v]) => <Text key={label} size="sm"><b>{label}:</b> {v}</Text>)}
              </Alert>
            )}
            <Stack gap="xs">
              {(current.log ?? []).map((l) => (
                <Card key={l.id} withBorder p="xs">
                  <Text size="xs" c="dimmed">{when(l.at)} · {l.actor} · {WORD[l.status] ?? l.status}</Text>
                  {l.text && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{l.text}</Text>}
                </Card>
              ))}
            </Stack>
          </Stack>
        )}
      </Drawer>
    </Stack>
  );
}
