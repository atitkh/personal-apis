// A calendar by its private link: adding one, and changing it. Its page is Connection.tsx, as with the others.
import { Alert, Button, Group, PasswordInput, Select, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useAct } from '../components/records';
import type { Connection } from './connectionsShared';

export interface CalendarTest { ok: boolean; error: string | null; name?: string | null; events?: number }
export const testText = (r: CalendarTest) => (r.ok ? `It works: ${r.name || 'a calendar without a name'}, ${(r.events ?? 0).toLocaleString()} event${r.events === 1 ? '' : 's'}.` : r.error || 'It cannot be read.');

const EVERY = [{ value: '300', label: '5 minutes' }, { value: '900', label: '15 minutes' }, { value: '1800', label: '30 minutes' }, { value: '3600', label: '1 hour' }];

function Often({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  // Another time can be set outside this page
  const data = EVERY.some((e) => e.value === value) ? EVERY : [...EVERY, { value, label: `${Math.round(Number(value) / 60)} minutes` }];
  return <Select label="Read it every" description="Google can take some hours to refresh the file, so a change may show up later." data={data} value={value} allowDeselect={false} onChange={(v) => v && onChange(v)} />;
}

const Help = () => (
  <Text size="sm" c="dimmed">
    In Google Calendar on a computer: Settings, choose the calendar on the left, &quot;Integrate calendar&quot;, then copy &quot;Secret address in iCal format&quot;. Whoever has this link can read the calendar, so paste it only here.
  </Text>
);

export function AddCalendar({ every, onClose }: { every: number; onClose: () => void }) {
  const act = useAct('connections');
  const go = useNavigate();
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [often, setOften] = useState(String(every));
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [tested, setTested] = useState<CalendarTest | null>(null);
  const test = async () => {
    setBusy('test');
    setTested(null);
    try { setTested(await api<CalendarTest>('/connections/test', { method: 'POST', body: JSON.stringify({ type: 'calendar', token: link.trim() }) })); } catch (e) { setTested({ ok: false, error: (e as Error).message }); }
    setBusy(null);
  };
  const save = async () => {
    let made: Connection | null = null;
    setBusy('save');
    const ok = await act(async () => { made = await api<Connection>('/connections', { method: 'POST', body: JSON.stringify({ type: 'calendar', title: title.trim(), token: link.trim(), every_seconds: Number(often) }) }); }, 'Saved. The hub reads it now.');
    setBusy(null);
    if (ok && made) go(`/connections/${(made as Connection).id}`);
  };
  return (
    <DetailModal title="Connect a calendar" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <Text size="sm" c="dimmed">Meetings go to the lifelog once they are over. The hub only reads the calendar, and you can add several.</Text>
        <TextInput label="Name" placeholder="Work" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <PasswordInput label="Private link" description="It is stored encrypted and never shown again." value={link} disabled={busy !== null} onChange={(e) => { setLink(e.currentTarget.value); setTested(null); }} autoComplete="off" />
        <Help />
        <Often value={often} onChange={setOften} />
        {tested && <Alert color={tested.ok ? 'teal' : 'red'} role="status">{testText(tested)}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button variant="default" loading={busy === 'test'} disabled={!link.trim() || busy === 'save'} onClick={test}>Test</Button>
          <Button loading={busy === 'save'} disabled={!title.trim() || !link.trim() || busy === 'test'} onClick={save}>Connect</Button>
        </Group>
      </Stack>
    </DetailModal>
  );
}

export function EditCalendar({ c, onClose }: { c: Connection; onClose: () => void }) {
  const act = useAct('connections');
  const [title, setTitle] = useState(c.title);
  const [link, setLink] = useState('');
  const [often, setOften] = useState(String(c.every_seconds ?? 900));
  const [busy, setBusy] = useState(false);
  const body = { ...(title.trim() !== c.title ? { title: title.trim() } : {}), ...(link.trim() ? { token: link.trim() } : {}), ...(Number(often) !== c.every_seconds ? { every_seconds: Number(often) } : {}) };
  const save = async () => {
    setBusy(true);
    const ok = await act(() => api(`/connections/${c.id}`, { method: 'PATCH', body: JSON.stringify(body) }), 'Saved.');
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <DetailModal title="Edit details" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <TextInput label="Name" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <PasswordInput label="New private link" description="Leave it empty to keep the saved one." value={link} onChange={(e) => setLink(e.currentTarget.value)} autoComplete="off" />
        <Help />
        <Often value={often} onChange={setOften} />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!title.trim() || !Object.keys(body).length} onClick={save}>Save</Button></Group>
      </Stack>
    </DetailModal>
  );
}
