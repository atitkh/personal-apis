import { Alert, Button, Card, Checkbox, CopyButton, Group, Modal, PasswordInput, Select, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface Show { titles: boolean; notes: boolean; personal: boolean }
interface Screen extends Show { awake: string | null; approve: boolean; view: string; views: string[]; pin: boolean; locked: boolean; id: number; name: string; created_at: string; expires_at: string | null; last_seen_at: string | null }
interface Agent { key: string; name: string; label: string | null; shown: boolean; may_show: boolean }

const LASTS = [{ value: '1', label: '1 day' }, { value: '30', label: '30 days' }, { value: '', label: 'Until I switch it off' }];
const awakeText = (a: string) => (a === 'on' ? 'On now, and keeping its display awake.'
  : a === 'unsupported' ? 'On now. Its browser cannot keep the display awake: set the device’s auto-lock to never.'
    : a === 'refused:NotAllowedError' ? 'On now, but its display may go to sleep. Tap the screen once: Safari asks for a touch after the page is opened.'
    : `On now, but the device is not letting it keep the display awake${a.startsWith('refused:') ? ` (${a.slice(8)})` : ''}. Check low power mode and auto-lock.`);
const VIEW_OPTIONS = [{ value: 'tiles', label: 'Tiles' }, { value: 'map', label: 'Map' }, { value: 'transit', label: 'Transit' }];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Shows({ value, onChange }: { value: Show; onChange: (v: Show) => void }) {
  return (
    <Stack gap="xs">
      <Checkbox label="Titles" description="Names of tasks, projects and records. Off: only what kind of thing it was." checked={value.titles} onChange={(e) => onChange({ ...value, titles: e.currentTarget.checked })} />
      <Checkbox label="What agents write" description="Their notes on tasks and in the logs of projects and papers, and the task’s description when a tile is tapped. Needs titles." disabled={!value.titles} checked={value.titles && value.notes} onChange={(e) => onChange({ ...value, notes: e.currentTarget.checked })} />
      <Checkbox label="Personal things" description="Trips, places, deadlines, notes, wardrobe, vehicles, people and the like. Off: they show as “something personal”." checked={value.personal} onChange={(e) => onChange({ ...value, personal: e.currentTarget.checked })} />
    </Stack>
  );
}

function ScreenForm({ existing: s, onDone }: { existing: Screen | null; onDone: (made?: { name: string; token: string }) => void }) {
  const [name, setName] = useState(s?.name ?? '');
  const [days, setDays] = useState('30');
  const [show, setShow] = useState<Show>({ titles: s?.titles ?? true, notes: s?.notes ?? true, personal: s?.personal ?? false });
  const [approve, setApprove] = useState(s?.approve ?? false);
  const [view, setView] = useState(s?.view ?? 'tiles');
  const shownView = view === 'transit' && !show.titles ? 'tiles' : view;
  const [usePin, setUsePin] = useState(s?.pin ?? true);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const may = approve && show.titles;
    if (may && usePin && !pin && !s?.pin) { setError({ message: 'Choose 4 numbers, or switch the PIN off.', field: 'pin' }); return; }
    setBusy(true);
    setError(null);
    try {
      // An empty PIN keeps the saved one
      const body = { name: name.trim(), ...show, approve: may, view: shownView, ...(!may || !usePin ? { pin: null } : pin ? { pin } : {}), ...(!s && { days: days ? Number(days) : null }) };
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
        <Select label="View" description="What the screen shows. Tiles: the agents, the clock and what was done. Map: everything in the hub at its place, and the camera follows the agents. Transit: a line for each project, and the agents ride between what they touch; needs titles. You can also swipe on the screen." allowDeselect={false} data={VIEW_OPTIONS.map((o) => ({ ...o, disabled: o.value === 'transit' && !show.titles }))} value={shownView} onChange={(v) => setView(v ?? 'tiles')} />
        <Checkbox label="Can approve tasks" description="The one thing a screen can change: a waiting task can be read there and approved with a tap. Needs titles. Leave it off on a screen that others can reach, or use a PIN." disabled={!show.titles} checked={approve && show.titles} onChange={(e) => setApprove(e.currentTarget.checked)} />
        {approve && show.titles && (
          <Stack gap="xs" pl="xl">
            <Checkbox label="Ask for a PIN" checked={usePin} onChange={(e) => setUsePin(e.currentTarget.checked)} />
            {usePin && <PasswordInput label="PIN" inputMode="numeric" maxLength={4} autoComplete="new-password" value={pin} onChange={(e) => setPin(e.currentTarget.value.replace(/\D/g, ''))} error={error?.field === 'pin' ? error.message : undefined}
              placeholder={s?.pin ? 'Saved. Type to replace it.' : ''} description="4 numbers. After 5 wrong tries, approving is locked until you unlock it here." />}
          </Stack>
        )}
        {error && !['name', 'pin'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
        <Actions><Button type="submit" loading={busy}>{s ? 'Save' : 'Make the link'}</Button></Actions>
      </Stack>
    </form>
  );
}

function AgentName({ agent, onSaved }: { agent: Agent; onSaved: () => void }) {
  const [label, setLabel] = useState(agent.label ?? '');
  const save = async (change: { label?: string; shown?: boolean; may_show?: boolean }) => {
    try {
      await api('/live-agents', { method: 'PUT', body: JSON.stringify({ key: agent.key, ...change }) });
      notifications.show({ color: 'green', message: change.may_show !== undefined ? (change.may_show ? `${agent.name} may show things` : `${agent.name} may not show things`) : change.shown === undefined ? 'Name saved' : change.shown ? `${agent.name} shows on the live screens` : `${agent.name} stays off the live screens` });
      onSaved();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  };
  const saveName = () => { if (label.trim() !== (agent.label ?? '')) save({ label: label.trim() }); };
  return (
    <Group align="flex-end" wrap="nowrap">
      <TextInput flex={1} label={agent.key} placeholder={agent.name} maxLength={24} autoComplete="off" value={label} onChange={(e) => setLabel(e.currentTarget.value)} onBlur={saveName} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <Switch mb={8} label="Show" aria-label={`Show ${agent.name}`} checked={agent.shown} onChange={(e) => save({ shown: e.currentTarget.checked })} />
      <Switch mb={8} label="May show things" aria-label={`${agent.name} may show things`} disabled={!agent.shown} checked={agent.shown && agent.may_show} onChange={(e) => save({ may_show: e.currentTarget.checked })} />
    </Group>
  );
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
  const unlock = async (s: Screen) => {
    try { await api(`/live-screens/${s.id}`, { method: 'PATCH', body: JSON.stringify({ unlock: true }) }); notifications.show({ color: 'green', message: `${s.name} can approve again` }); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
    reload();
  };
  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the live screens.'}</Alert>;
  const { screens, agents } = query.data;
  const link = made ? `${window.location.origin}/live/#${made.token}` : '';
  const shows = (s: Screen) => [s.titles ? 'titles' : 'no titles', s.titles && s.notes && 'agents’ notes', s.personal && 'personal things'].filter(Boolean).join(', ');
  return (
    <Stack>
      <SectionCard h="auto" title="Live screens" description="A full-screen page for a tablet or monitor that stays on: what the agents are doing now, what they read and change, and what waits for you. Its link only shows this page and is not a sign-in. It can change nothing, unless you let a screen approve tasks.">
        <Stack>
          {!screens.length && <Text size="sm">No screens yet.</Text>}
          {screens.map((s) => {
            const over = s.expires_at !== null && new Date(s.expires_at) <= new Date();
            return (
              <Card key={s.id} withBorder>
                <Stack gap={4}>
                  <Text fw={600}>{s.name}</Text>
                  <Text size="sm" c={over ? 'red' : 'dimmed'}>{over ? `Ended ${when(s.expires_at!)}` : s.expires_at ? `Works until ${when(s.expires_at)}` : 'Works until you switch it off'} · {s.last_seen_at ? `Last seen ${when(s.last_seen_at)}` : 'Not opened yet'}</Text>
                  <Text size="sm" c="dimmed">Shows {shows(s)}.{s.approve && ` Can approve tasks, ${s.pin ? 'with a PIN' : 'without a PIN'}.`}</Text>
                  {s.awake && <Text size="sm" c={s.awake === 'on' ? 'dimmed' : 'orange'}>{awakeText(s.awake)}</Text>}
                  {s.locked && <Text size="sm" c="red">Approving is locked after 5 wrong PINs.</Text>}
                  <Group gap="xs" mt={4}>
                    <Button size="xs" variant="default" onClick={() => setEditing(s)}>Edit</Button>
                    {s.locked && <Button size="xs" onClick={() => unlock(s)}>Unlock</Button>}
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
        <SectionCard h="auto" title="Agents" description="What each agent is called on the live screens (empty keeps the name in grey), whether they show what it does, and whether it may put things on them (pictures, outfits, trips, flights, lists, projects, deadlines). It also needs Show things access to Live screens on its key, and Live screens set to Read and write under Agents, Access. A task that waits for you shows either way.">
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
