import { Alert, Anchor, Breadcrumbs, Button, Group, Modal, Skeleton, Stack, Text, Title } from '@mantine/core';
import { IconArrowRight } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Ask, ConfirmModal, useAct } from '../components/records';
import { Actions, SectionCard } from '../components/ui';
import { ago, AppIcon, domainOf, Dot, lookOf, QuietAlert, type SourcesData, type Tone } from './connectionsShared';
import './connections.css';

const PROFILE = 'overland://profile?kind=tracking&name=Hub&tracking_mode=both&visit_tracking=true&desired_accuracy=10m&activity_type=other&logging_mode=all&batch_size=200&min_distance=10m&min_time=5s&auto_stop_radius=75&auto_stop_time=300&resume_with_geofence=100m&discard_stationary=true';
const BRINGS = ['Routes', 'Arrivals and leaving', 'Walk, run, bike, drive', 'Wi-Fi'];
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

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
          <Text size="sm">If nothing arrives after a minute, tap Send Now once with the profile Default, then switch back to Hub.</Text>
          <Text size="sm">While you sit still it sends about one point an hour.</Text>
        </Stack>
        <Actions><Button onClick={onClose}>Done</Button></Actions>
      </Stack>
    </Modal>
  );
}

const Fact = ({ label, value }: { label: string; value: string }) => <Group justify="space-between" wrap="nowrap" align="flex-start"><Text size="sm" c="dimmed">{label}</Text><Text size="sm" ta="right" style={{ overflowWrap: 'anywhere' }}>{value}</Text></Group>;

export function ConnectionOverland() {
  const q = useQuery({ queryKey: ['personal-data', 'sources'], queryFn: () => api<SourcesData>('/locations/sources'), refetchInterval: 30000 });
  const act = useAct('personal-data');
  const [link, setLink] = useState('');
  const [ask, setAsk] = useState<Ask | null>(null);

  if (!q.data) return q.error ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={320} />;
  const url = q.data.overland_url;
  const s = q.data.sources.find((x) => x.source === 'overland');
  const key = s?.key ?? null;
  const last = s?.last_point_at ?? null;
  const state: { tone: Tone; text: string } = !key ? { tone: 'none', text: 'not set up' } : key.paused ? { tone: 'none', text: 'paused' }
    : last ? { tone: 'good', text: 'connected' } : { tone: 'none', text: 'set up, no data yet' };
  const failed = q.data.failures.find((f) => f.source === 'overland');
  const unknown = q.data.failures.find((f) => f.source === null && f.route === 'overland');
  const { icon: To, title, to, color } = domainOf('locations');

  const setUp = (old: number | null) => act(async () => {
    if (old !== null) await api(`/location-keys/${old}`, { method: 'DELETE' });
    const made = await api<{ token: string }>('/location-keys', { method: 'POST', body: JSON.stringify({ source: 'overland' }) });
    setLink(`overland://setup?url=${encodeURIComponent(url!)}&token=${encodeURIComponent(made.token)}&device_id=iphone`);
  });

  return (
    <Stack>
      <Breadcrumbs><Anchor component={Link} to="/connections" size="sm" c="dimmed">Connections</Anchor><Text size="sm" c="dimmed">Overland</Text></Breadcrumbs>
      <Group justify="space-between">
        <Group wrap="nowrap">
          <AppIcon {...lookOf('overland')} size={56} />
          <div><Title order={2} fz={26}>Overland</Title><Text size="sm" c="dimmed" role="status"><Dot tone={state.tone} />{state.text}</Text></div>
        </Group>
        {key && <Button variant="default" onClick={() => act(() => api(`/location-keys/${key.id}`, { method: 'PATCH', body: JSON.stringify({ paused: !key.paused }) }), key.paused ? 'Resumed' : 'Paused')}>{key.paused ? 'Resume' : 'Pause'}</Button>}
      </Group>
      {!key && <div><Text size="sm">Overland is an app on your phone that sends the hub where you are.</Text><Text size="sm">With it the map has your exact routes, your visits and how you moved.</Text></div>}
      <QuietAlert quiet={q.data.quiet} />
      {!url && <Alert color="orange">The hub has no public HTTPS address (HUB_PUBLIC_URL), so the phone cannot be set up.</Alert>}
      <div className="cn-one">
        <SectionCard h="auto" title="What it brings in, and where it goes">
          {BRINGS.map((name) => (
            <div key={name} className="cn-row">
              <Text fw={600} size="sm">{name}</Text>
              <Link to={to} className="cn-goes"><IconArrowRight size={16} color="var(--mantine-color-dimmed)" aria-label="goes to" /><To size={17} color={color} aria-hidden /><Text size="sm" component="span" truncate>{title}</Text></Link>
            </div>
          ))}
          <Text size="xs" c="dimmed" mt="xs">{last ? `Last data ${ago(last)}` : 'No data yet'} · {count(s?.today ?? 0, 'point')} today, {(s?.total ?? 0).toLocaleString()} in all.</Text>
        </SectionCard>
        <SectionCard h="auto" title="Connection">
          <Stack gap="xs">
            <Fact label="State" value={!key ? 'not set up' : key.paused ? 'paused' : 'connected'} />
            <Fact label="Sends to" value={url ?? 'no address'} />
            <Fact label="Token" value={key ? 'saved, never shown' : 'none'} />
            <Fact label="Last failed call" value={failed ? `HTTP ${failed.status}, ${ago(failed.last_at)} (${count(failed.count, 'time')})` : 'none since the hub started'} />
            {unknown && <Fact label="Without a valid token" value={`HTTP ${unknown.status}, ${ago(unknown.last_at)} (${count(unknown.count, 'time')})`} />}
            {url && (
              <Group gap="xs" mt="xs">
                {!key ? <Button size="xs" onClick={() => setUp(null)}>Set up</Button>
                  : <Button size="xs" variant="default" onClick={() => setAsk({ title: 'Make a new link?', body: 'The phone stops sending until you open the new link on it. Points already stored stay.', confirm: 'New link', danger: true, run: () => setUp(key.id) })}>New link</Button>}
              </Group>
            )}
          </Stack>
        </SectionCard>
      </div>
      {link && <SetupModal link={link} onClose={() => setLink('')} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
