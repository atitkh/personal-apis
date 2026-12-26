import { Alert, Button, Card, Checkbox, CopyButton, Group, Modal, Select, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface Show { titles: boolean; notes: boolean; personal: boolean }
interface Screen extends Show { id: number; name: string; created_at: string; expires_at: string | null; last_seen_at: string | null }
interface Agent { key: string; name: string; label: string | null }

const LASTS = [{ value: '1', label: '1 day' }, { value: '30', label: '30 days' }, { value: '', label: 'Until I switch it off' }];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Shows({ value, onChange }: { value: Show; onChange: (v: Show) => void }) {
  return (
    <Stack gap="xs">
      <Checkbox label="Titles" description="Names of tasks, projects and records. Off: only what kind of thing it was." checked={value.titles} onChange={(e) => onChange({ ...value, titles: e.currentTarget.checked })} />
      <Checkbox label="What agents write" description="Their notes on tasks and in the logs of projects and papers. Needs titles." disabled={!value.titles} checked={value.titles && value.notes} onChange={(e) => onChange({ ...value, notes: e.currentTarget.checked })} />
      <Checkbox label="Personal things" description="Trips, places, deadlines, notes, wardrobe, vehicles, people and the like. Off: they show as “something personal”." checked={value.personal} onChange={(e) => onChange({ ...value, personal: e.currentTarget.checked })} />
    </Stack>
  );
}

function ScreenForm({ existing: s, onDone }: { existing: Screen | null; onDone: (made?: { name: string; token: string }) => void }) {
  const [name, setName] = useState(s?.name ?? '');
  const [days, setDays] = useState('30');
  const [show, setShow] = useState<Show>({ titles: s?.titles ?? true, notes: s?.notes ?? true, personal: s?.personal ?? false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), ...show, ...(!s && { days: days ? Number(days) : null }) };
      const r = await api<Screen & { token: string }>(s ? `/live-screens/${s.id}` : '/live-screens', { method: s ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onDone(s ? undefined : r);
    } catch (x) {
      setError({ message: (x as Error).message, field: (x as ApiError).data?.field });
      setBusy(false);
    }
  };
  return (
    <form noValidate onSubmit={submit}>
      <Stack>
        <TextInput label="Name" placeholder="Desk tablet" maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.currentTarget.value)} error={error?.field === 'name' ? error.message : undefined} />
        {!s && <Select label="The link works for" allowDeselect={false} data={LASTS} value={days} onChange={(v) => setDays(v ?? '')} />}
        <Shows value={show} onChange={setShow} />
        {error && error.field !== 'name' && <Alert color="red">{error.message}</Alert>}
        <Actions><Button type="submit" loading={busy}>{s ? 'Save' : 'Make the link'}</Button></Actions>
      </Stack>
    </form>
  );
}

function AgentName({ agent, onSaved }: { agent: Agent; onSaved: () => void }) {
  const [label, setLabel] = useState(agent.label ?? '');
  const save = async () => {
    if (label.trim() === (agent.label ?? '')) return;
    try {
      await api('/live-agents', { method: 'PUT', body: JSON.stringify({ key: agent.key, label: label.trim() }) });
      notifications.show({ color: 'green', message: 'Name saved' });
      onSaved();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  };
  return <TextInput label={agent.key} placeholder={agent.name} maxLength={24} autoComplete="off" value={label} onChange={(e) => setLabel(e.currentTarget.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />;
}

export function SettingsLive() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['live-screens'], queryFn: () => api<{ screens: Screen[]; agents: Agent[] }>('/live-screens') });
  const [editing, setEditing] = useState<Screen | 'new' | null>(null);
  const [made, setMade] = useState<{ name: string; token: string } | null>(null);
  const [ending, setEnding] = useState<Screen | null>(null);
  const reload = () => client.invalidateQueries({ queryKey: ['live-screens'] });
  const end = async (s: Screen) => {
    setEnding(null);
    try { await api(`/live-screens/${s.id}`, { method: 'DELETE' }); notifications.show({ color: 'green', message: `${s.name} is switched off` }); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
    reload();
  };
  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the live screens.'}</Alert>;
  const { screens, agents } = query.data;
  const link = made ? `${window.location.origin}/live/#${made.token}` : '';
  const shows = (s: Screen) => [s.titles ? 'titles' : 'no titles', s.titles && s.notes && 'agents’ notes', s.personal && 'personal things'].filter(Boolean).join(', ');
  return (
    <Stack>
      <SectionCard h="auto" title="Live screens" description="A full-screen page for a tablet or monitor that stays on: what the agents are doing now, what they read and change, and what waits for you. Its link only shows this page. It is not a sign-in and can change nothing.">
        <Stack>
          {!screens.length && <Text size="sm">No screens yet.</Text>}
          {screens.map((s) => {
            const over = s.expires_at !== null && new Date(s.expires_at) <= new Date();
            return (
              <Card key={s.id} withBorder>
                <Stack gap={4}>
                  <Text fw={600}>{s.name}</Text>
                  <Text size="sm" c={over ? 'red' : 'dimmed'}>{over ? `Ended ${when(s.expires_at!)}` : s.expires_at ? `Works until ${when(s.expires_at)}` : 'Works until you switch it off'} · {s.last_seen_at ? `Last seen ${when(s.last_seen_at)}` : 'Not opened yet'}</Text>
                  <Text size="sm" c="dimmed">Shows {shows(s)}.</Text>
                  <Group gap="xs" mt={4}>
                    <Button size="xs" variant="default" onClick={() => setEditing(s)}>Edit</Button>
                    <Button size="xs" variant="subtle" color="red" onClick={() => setEnding(s)}>Switch off</Button>
                  </Group>
                </Stack>
              </Card>
            );
          })}
          <Actions><Button onClick={() => setEditing('new')}>Add a screen</Button></Actions>
        </Stack>
      </SectionCard>
      {agents.length > 0 && (
        <SectionCard h="auto" title="Agent names" description="What each agent is called on the live screens. Empty keeps the name in grey.">
          <Stack>{agents.map((a) => <AgentName key={a.key} agent={a} onSaved={reload} />)}</Stack>
        </SectionCard>
      )}
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing && editing !== 'new' ? `Edit ${editing.name}` : 'Add a screen'}>
        {editing !== null && <ScreenForm existing={editing === 'new' ? null : editing} onDone={(m) => { setEditing(null); if (m) setMade(m); reload(); }} />}
      </Modal>
      <Modal opened={made !== null} onClose={() => setMade(null)} title={`Link for ${made?.name}`} closeOnClickOutside={false}>
        <Stack>
          <Text size="sm">Open this on the screen. It is shown only now; if you lose it, switch the screen off and add it again.</Text>
          <TextInput aria-label="Link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
          <Group justify="flex-end">
            <Button variant="default" component="a" href={link} target="_blank" rel="noreferrer">Open here</Button>
            <CopyButton value={link}>{({ copied, copy }) => <Button onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Button>}</CopyButton>
          </Group>
        </Stack>
      </Modal>
      <Modal opened={ending !== null} onClose={() => setEnding(null)} title={`Switch off ${ending?.name}?`}>
        <Stack>
          <Text size="sm">Its link stops working at once and cannot be switched on again.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setEnding(null)}>Cancel</Button>
            <Button color="red" onClick={() => ending && end(ending)}>Switch off</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
