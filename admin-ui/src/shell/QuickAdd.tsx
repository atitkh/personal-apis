import { Anchor, Button, Group, SegmentedControl, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useDirtyGuard } from '../components/dirty';
import { QUICK_ADD } from './quickAddEvent';

type Kind = 'note' | 'deadline' | 'task' | 'preference';
const KINDS: { value: Kind; label: string; domain: string }[] = [
  { value: 'note', label: 'Note', domain: 'notes' }, { value: 'deadline', label: 'Deadline', domain: 'deadlines' },
  { value: 'task', label: 'Agent task', domain: 'agent_tasks' }, { value: 'preference', label: 'Preference', domain: 'preferences' },
];
const AREAS = ['travel', 'communication', 'work', 'food', 'health', 'devices', 'home', 'other'];
const DEADLINE_KINDS = ['task', 'document', 'insurance', 'license', 'subscription', 'membership', 'bill', 'other'];
const BLANK = { title: '', body: '', date: '', kind: 'task', area: 'work', value: '' };

function Form({ kind, onDone }: { kind: Kind; onDone: (link: string, what: string) => void }) {
  const [v, setV] = useState(BLANK);
  useDirtyGuard(JSON.stringify(v) !== JSON.stringify(BLANK));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const put = (k: keyof typeof BLANK) => (value: string) => setV((old) => ({ ...old, [k]: value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const title = v.title.trim();
    if (!title) return setError(kind === 'preference' ? 'Give it a name, like airline seat.' : 'Give it a title.');
    if (kind === 'deadline' && !v.date) return setError('Pick the due date.');
    if (kind === 'preference' && !v.value.trim()) return setError('Give it a value.');
    setError('');
    setBusy(true);
    try {
      const post = <T,>(path: string, body: object) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
      if (kind === 'note') {
        const r = await post<{ id: number }>('/notes', { title, body: v.body });
        onDone(`#/notes/${r.id}`, 'Note added');
      } else if (kind === 'deadline') {
        const r = await post<{ id: number }>('/deadlines', { title, due_date: v.date, kind: v.kind });
        onDone(`#/deadlines?id=${r.id}`, 'Deadline added');
      } else if (kind === 'task') {
        await post('/agent-tasks', { title, ...(v.body.trim() && { brief: v.body.trim() }) });
        onDone('#/agent-tasks', 'Task added, open for agents');
      } else {
        const r = await post<{ id: number }>('/preferences', { area: v.area, key: title.toLowerCase().replace(/[\s-]+/g, '_'), value: v.value.trim() });
        onDone(`#/preferences?id=${r.id}`, 'Preference saved');
      }
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="sm">
        {kind === 'preference' && <Select label="Area" data={AREAS} value={v.area} allowDeselect={false} onChange={(x) => put('area')(x ?? 'other')} />}
        <TextInput label={kind === 'preference' ? 'Name' : 'Title'} data-autofocus maxLength={160} value={v.title} onChange={(e) => put('title')(e.currentTarget.value)} />
        {kind === 'deadline' && (
          <Group grow>
            <TextInput type="date" label="Due" value={v.date} onChange={(e) => put('date')(e.currentTarget.value)} />
            <Select label="Kind" data={DEADLINE_KINDS} value={v.kind} allowDeselect={false} onChange={(x) => put('kind')(x ?? 'task')} />
          </Group>
        )}
        {(kind === 'note' || kind === 'task') && <Textarea label={kind === 'note' ? 'Text' : 'Brief'} autosize minRows={4} maxRows={12} value={v.body} onChange={(e) => put('body')(e.currentTarget.value)} />}
        {kind === 'preference' && <TextInput label="Value" description="Plain facts only: no passwords, numbers or keys." maxLength={500} value={v.value} onChange={(e) => put('value')(e.currentTarget.value)} />}
        {kind === 'task' && <Text size="xs" c="dimmed">A task you add yourself is approved already, so agents can claim it.</Text>}
        {error && <Text size="sm" c="red" role="alert">{error}</Text>}
        <Group justify="flex-end"><Button type="submit" loading={busy}>Add</Button></Group>
      </Stack>
    </form>
  );
}

function Window({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const domains = useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: { name: string; enabled: boolean }[] }>('/domains') });
  const off = new Set((domains.data?.domains ?? []).filter((d) => !d.enabled).map((d) => d.name));
  const kinds = KINDS.filter((k) => !off.has(k.domain));
  const [picked, setKind] = useState<Kind>('note');
  const kind = kinds.some((k) => k.value === picked) ? picked : kinds[0]?.value;
  const done = (link: string, what: string) => {
    client.invalidateQueries();
    notifications.show({ color: 'green', message: <>{what}. <Anchor href={link} size="sm">Open it</Anchor></> });
    onClose();
  };
  return (
    <DetailModal title="Quick add" onClose={onClose} size="min(560px, 94vw)">
      {kind ? (
        <Stack gap="md">
          <SegmentedControl fullWidth aria-label="What to add" value={kind} onChange={(v) => setKind(v as Kind)} data={kinds.map(({ value, label }) => ({ value, label }))} />
          <Form key={kind} kind={kind} onDone={done} />
        </Stack>
      ) : <Text size="sm">Notes, deadlines, tasks and preferences are all switched off.</Text>}
    </DetailModal>
  );
}

// Mounted once in the shell; opened by the header button, the palette or the q key.
export function QuickAdd() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(QUICK_ADD, on);
    return () => window.removeEventListener(QUICK_ADD, on);
  }, []);
  return open ? <Window onClose={() => setOpen(false)} /> : null;
}
