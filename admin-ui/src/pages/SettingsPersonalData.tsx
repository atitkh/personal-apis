import { Accordion, Alert, Anchor, Badge, Button, Card, Group, Modal, SimpleGrid, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Counts, Forget, ForgetModal, forgetDoomed, toLocal } from '../components/forgetRange';
import { Ask, ConfirmModal, DeleteModal, Doomed, toast, useAct, when } from '../components/records';
import { Actions, SectionCard } from '../components/ui';
import type { ConnectionsData } from './connectionsShared';

interface Source { source: string; key: { id: number; paused: boolean; last_used_at: string | null } | null; last_point_at: string | null; today: number; total: number }
interface Data { timezone: string; sources: Source[]; points: number; visits: number; trips: number; first_date: string | null; overland_url: string | null }

const ABOUT: Record<string, { name: string; sends: string }> = {
  overland: { name: 'Overland', sends: 'Positions, how you move, visits, Wi-Fi and battery, from the app on your phone.' },
  'home-assistant': { name: 'Home Assistant', sends: 'The iPhone’s position, activity and Wi-Fi. It fills the gaps of Overland.' },
};
const PROFILE = 'overland://profile?kind=tracking&name=Hub&tracking_mode=both&visit_tracking=true&desired_accuracy=10m&activity_type=other&logging_mode=all&batch_size=200&min_distance=10m&min_time=10s&auto_stop_radius=75&auto_stop_time=300&resume_with_geofence=100m&discard_stationary=true';
const num = (n: number) => n.toLocaleString();
const count = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const ago = (iso: string) => {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : when(iso);
};

// Drawn here as SVG: the page's CSP lets nothing be asked from outside.
function Qr({ text, label }: { text: string; label: string }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const n = code.getModuleCount();
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${n + 8} ${n + 8}`} width="240" height="240" shapeRendering="crispEdges" style={{ alignSelf: 'center', background: '#fff' }}>
      <path d={path} fill="#000" />
    </svg>
  );
}

function SetupModal({ link, onClose }: { link: string; onClose: () => void }) {
  return (
    <Modal opened onClose={onClose} title="Set up Overland" closeOnClickOutside={false}>
      <Stack>
        <Title order={6}>1. Connect</Title>
        <Qr text={link} label="QR code that connects Overland to the hub" />
        <Anchor href={link} size="sm">Open in Overland</Anchor>
        <Text size="sm" c="orange">This code holds a secret and is shown only once.</Text>
        <Title order={6}>2. Tracking profile</Title>
        <Qr text={PROFILE} label="QR code of the tracking profile Hub" />
        <Anchor href={PROFILE} size="sm">Open in Overland</Anchor>
        <Stack gap={4}>
          <Text size="sm">Install Overland on the phone.</Text>
          <Text size="sm">Open 1, then 2. Swipe the profile “Hub” to the right and tap Use.</Text>
          <Text size="sm">Turn on Tracking Enabled and allow location “Always”.</Text>
        </Stack>
        <Actions><Button onClick={onClose}>Done</Button></Actions>
      </Stack>
    </Modal>
  );
}

interface Episode { kind: string; title: string; start_at: string; end_at: string | null }
interface Compared { date: string; tz: string; matched: { new: Episode; old: Episode; start_shift: number; end_shift: number; other_name: boolean }[]; only_new: Episode[]; only_old: Episode[] }
interface Comparison { mode: 'compare' | 'write'; since: string | null; days: Compared[] }

const shifted = (what: string, min: number) => (min ? `${what} ${Math.abs(min)} min ${min > 0 ? 'later' : 'earlier'}` : '');
const differs = (m: Compared['matched'][number]) => [shifted('starts', m.start_shift), shifted('ends', m.end_shift), m.other_name ? 'other name' : ''].filter(Boolean).join(', ');
const byStart = (a: { e: Episode }, b: { e: Episode }) => a.e.start_at.localeCompare(b.e.start_at);

function Side({ title, rows, tz }: { title: string; rows: { e: Episode; note: string }[]; tz: string }) {
  const at = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '');
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>{title}</Text>
      {!rows.length && <Text size="sm" c="dimmed">Nothing.</Text>}
      {rows.map(({ e, note }) => (
        <div key={`${e.kind} ${e.start_at} ${e.title}`}>
          <Text size="sm">{at(e.start_at)} to {at(e.end_at)} · {e.title}</Text>
          <Text size="xs" c={note === 'same' ? 'dimmed' : 'orange'}>{note}</Text>
        </div>
      ))}
    </Stack>
  );
}

function LifelogCard() {
  const query = useQuery({ queryKey: ['personal-data', 'compare'], queryFn: () => api<Comparison>('/locations/compare?days=7') });
  const act = useAct('personal-data');
  const [ask, setAsk] = useState<Ask | null>(null);
  const data = query.data;
  const set = (mode: Comparison['mode']) => act(() => api('/locations/lifelog', { method: 'PUT', body: JSON.stringify({ mode }) }), mode === 'write' ? 'Writing is on' : 'Writing is off');
  return (
    <SectionCard h="auto" title="Lifelog">
      {!data ? (query.error ? <Alert color="red">{query.error.message}</Alert> : <Skeleton h={80} />) : (
        <Stack gap="xs">
          <Text size="sm">{data.mode === 'write' ? 'The hub writes finished visits and trips to the lifelog.' : 'For now the hub only compares and writes nothing.'}</Text>
          <Text size="sm" c="dimmed">{data.since ? `Comparing since ${data.since}.` : 'Nothing to compare yet: there are no visits.'}</Text>
          <Accordion variant="contained">
            {data.days.map((d) => {
              const count = d.only_new.length + d.only_old.length + d.matched.filter(differs).length;
              return (
                <Accordion.Item key={d.date} value={d.date}>
                  <Accordion.Control>
                    <Text size="sm">{d.date} · {!d.matched.length && !d.only_new.length && !d.only_old.length ? 'nothing' : count ? `${count} difference${count === 1 ? '' : 's'}` : 'the same'}</Text>
                  </Accordion.Control>
                  <Accordion.Panel>
                    <SimpleGrid cols={{ base: 1, sm: 2 }}>
                      <Side title="New way" tz={d.tz} rows={[...d.matched.map((m) => ({ e: m.new, note: differs(m) || 'same' })), ...d.only_new.map((e) => ({ e, note: 'only the new way' }))].sort(byStart)} />
                      <Side title="Nightly job" tz={d.tz} rows={[...d.matched.map((m) => ({ e: m.old, note: differs(m) ? 'differs' : 'same' })), ...d.only_old.map((e) => ({ e, note: 'only the nightly job' }))].sort(byStart)} />
                    </SimpleGrid>
                  </Accordion.Panel>
                </Accordion.Item>
              );
            })}
          </Accordion>
          <Switch
            label="Write visits and trips to the lifelog"
            checked={data.mode === 'write'}
            onChange={(e) => (e.currentTarget.checked
              ? setAsk({ title: 'Write to the lifelog?', body: 'Finished visits and trips become lifelog episodes, which agents with lifelog access can read. The nightly job has to stop filing its own first (task #110), or both will file.', confirm: 'Write', danger: true, run: () => set('write') })
              : set('compare'))}
          />
        </Stack>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </SectionCard>
  );
}

export function SettingsPersonalData() {
  const query = useQuery({ queryKey: ['personal-data', 'sources'], queryFn: () => api<Data>('/locations/sources'), refetchInterval: 60000 });
  const connections = useQuery({ queryKey: ['connections', 'all'], queryFn: () => api<ConnectionsData>('/connections') });
  const home = connections.data?.connections.find((c) => c.type === 'home-assistant');
  // As on the lifelog page: location points only go when all sources are forgotten, so only lifelog sources are offered.
  const lifelog = useQuery({ queryKey: ['lifelog', 'sources'], queryFn: () => api<{ sources: { label: string }[] }>('/lifelog/sources') });
  const act = useAct('personal-data');
  const [link, setLink] = useState('');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [worked, setWorked] = useState('');

  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the sources.'}</Alert>;
  const data = query.data;
  const today = toLocal(new Date().toISOString(), data.timezone).slice(0, 10);
  const date = picked || today;

  const setUp = (old: number | null) => act(async () => {
    if (old !== null) await api(`/location-keys/${old}`, { method: 'DELETE' });
    const made = await api<{ token: string }>('/location-keys', { method: 'POST', body: JSON.stringify({ source: 'overland' }) });
    setLink(`overland://setup?url=${encodeURIComponent(data.overland_url!)}&token=${encodeURIComponent(made.token)}&device_id=iphone`);
  });
  const workOut = async () => {
    setBusy(true);
    setWorked('');
    try {
      const c = await api<{ visits: number; trips: number; removed: number }>('/locations/work-out', { method: 'POST', body: JSON.stringify({ date }) });
      setWorked(`${date}: ${count(c.visits, 'visit')} and ${count(c.trips, 'trip')} written, ${num(c.removed)} removed.`);
      query.refetch();
    } catch (x) {
      toast(`Could not work the day out. ${(x as Error).message}`, 'red');
    }
    setBusy(false);
  };
  const forget = (range: Forget, c: Counts) => {
    setForgetting(false);
    setDoomed(forgetDoomed(range, c, () => setWorked('')));
  };

  return (
    <Stack>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        {data.sources.map((s) => {
          const about = ABOUT[s.source] ?? { name: s.source, sends: 'Location points.' };
          const key = s.key;
          return (
            <Card key={s.source} withBorder>
              <Stack gap="xs">
                <Group justify="space-between">
                  <Title order={5}>{about.name}</Title>
                  <Badge color={!key ? 'gray' : key.paused ? 'orange' : 'green'}>{!key ? 'Not set up' : key.paused ? 'Paused' : 'On'}</Badge>
                </Group>
                <Text size="sm">{about.sends}</Text>
                <Text size="sm" c="dimmed">{s.last_point_at ? `Last data ${ago(s.last_point_at)}` : 'No data yet'} · {count(s.today, 'point')} today</Text>
                {s.source === 'overland' && !data.overland_url && <Alert color="orange">The hub has no public HTTPS address (HUB_PUBLIC_URL), so the phone cannot be set up.</Alert>}
                <Group gap="xs">
                  {s.source === 'home-assistant' && <Button size="xs" variant="light" component={Link} to={home ? `/connections/${home.id}` : '/connections'}>{home ? 'Open the connection' : 'Connections'}</Button>}
                  {key && <Button size="xs" variant="default" onClick={() => act(() => api(`/location-keys/${key.id}`, { method: 'PATCH', body: JSON.stringify({ paused: !key.paused }) }), key.paused ? 'Resumed' : 'Paused')}>{key.paused ? 'Resume' : 'Pause'}</Button>}
                  {s.source === 'overland' && data.overland_url && !key && <Button size="xs" onClick={() => setUp(null)}>Set up</Button>}
                  {s.source === 'overland' && data.overland_url && key && <Button size="xs" variant="subtle" onClick={() => setAsk({ title: 'Make a new link?', body: 'The phone stops sending until you open the new link on it. Points already stored stay.', confirm: 'New link', danger: true, run: () => setUp(key.id) })}>New link</Button>}
                </Group>
              </Stack>
            </Card>
          );
        })}
      </SimpleGrid>
      <SectionCard h="auto" title="What is kept">
        <Stack gap={4}>
          <Text size="sm">{count(data.points, 'point')}, {count(data.visits, 'visit')} and {count(data.trips, 'trip')}{data.first_date ? `, since ${data.first_date}` : ''}.</Text>
          <Text size="sm" c="dimmed">Everything is kept until you forget it. Older backups keep it until they rotate out.</Text>
        </Stack>
      </SectionCard>
      <SectionCard h="auto" title="Who can see it">
        <Stack gap={4}>
          <Text size="sm">Exact points, routes and the map: only you.</Text>
          <Text size="sm">Visits by place name: agents with lifelog access (later, when visits go to the lifelog).</Text>
        </Stack>
      </SectionCard>
      <LifelogCard />
      <SectionCard h="auto" title="Work out a day again" description="Makes the visits and trips of one day again from its points. What you changed by hand stays.">
        <Stack gap="xs">
          <Group align="flex-end">
            <TextInput type="date" label="Day" max={today} value={date} onChange={(e) => { setPicked(e.currentTarget.value); setWorked(''); }} />
            <Button loading={busy} disabled={!date} onClick={workOut}>Work out again</Button>
          </Group>
          {worked && <Text size="sm" role="status">{worked}</Text>}
        </Stack>
      </SectionCard>
      <SectionCard h="auto" title="Forget a time range" description="Removes what was recorded between two times, everywhere in the hub. It cannot be undone.">
        <Actions><Button color="red" variant="light" onClick={() => setForgetting(true)}>Forget a time range</Button></Actions>
      </SectionCard>
      {link && <SetupModal link={link} onClose={() => setLink('')} />}
      {forgetting && <ForgetModal date={date} tz={data.timezone} sources={lifelog.data?.sources ?? []} onClose={() => setForgetting(false)} onPick={forget} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="personal-data" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
