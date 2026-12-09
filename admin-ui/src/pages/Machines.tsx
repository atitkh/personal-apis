import { Alert, Anchor, Badge, Button, Card, Code, Group, Modal, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Tabs, TagsInput, Text, Textarea, TextInput } from '@mantine/core';
import { IconDeviceDesktop, IconSearch, IconWifi } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Linked } from '../components/notes';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, History, Revision, toast, useAct, when } from '../components/records';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';
import { Machine, machinePath, useMachines } from '../shell/machines';

const SITES: [string, string][] = [['home', 'Home'], ['lab', 'Lab'], ['cloud', 'Cloud'], ['portable', 'Portable']];
const SITE: Record<string, string> = Object.fromEntries(SITES);
const FIELDS: Field[] = [
  { name: 'role', label: 'Role', help: 'What it is for, in a few words.' },
  { name: 'os', label: 'Operating system' },
  { name: 'cpu', label: 'CPU' },
  { name: 'ram', label: 'RAM' },
  { name: 'gpu', label: 'GPU' },
  { name: 'storage', label: 'Storage' },
  { name: 'site', label: 'Site', type: 'select', options: [['none', 'Not stated'], ...SITES] },
  { name: 'owner', label: 'Owner', type: 'entity', kinds: ['person', 'organization'], help: 'Who owns or looks after it.' },
  { name: 'access_notes', label: 'Access notes', type: 'textarea', help: 'How to reach it, in plain words. Never a password, key or number: text that looks like one is refused.' },
  { name: 'vault_ref', label: 'Vault item', help: 'The name of the vault item, never the secret itself.', wide: true },
];

interface HostProject {
  slug: string; title: string; status: string; uses: string[];
  locations: { path: string; note?: string | null }[];
  deployments: { url?: string | null; port?: number | null; container?: string | null; note?: string | null }[];
}
interface Detail extends Machine {
  description?: string | null; rev: number; created_at: string; updated_at: string;
  hosts: { count: number; projects: HostProject[] };
  history: Revision[];
  tailscale: null | {
    online: boolean | null; last_seen?: string | null; synced_at: string; hostname?: string | null; dns_name?: string | null; os?: string | null;
    exit_node?: boolean; in_peer_list?: boolean; ips: string[];
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Online({ online, lastSeen }: { online: boolean | null; lastSeen?: string | null }) {
  if (online === null && !lastSeen) return null;
  return (
    <Badge variant="dot" color={online ? 'teal' : 'gray'} title={lastSeen ? `Last seen ${when(lastSeen)}` : undefined}>
      {online ? 'Online' : online === false ? 'Offline' : 'Unknown'}
    </Badge>
  );
}

// The board as it was left, for the "All machines" link.
let lastSearch = '';

export function Machines() {
  const [params, setParams] = useSearchParams();
  lastSearch = params.toString();
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const kind = params.get('kind') ?? '';
  const site = params.get('site') ?? '';
  const online = params.get('online') ?? '';
  const q = params.get('q') ?? '';
  const list = useMachines();
  const all = list.data?.machines ?? [];
  const t = list.data?.totals;
  const needle = q.trim().toLowerCase();
  const shown = all.filter((m) => (!kind || m.kind === kind)
    && (!site || (site === 'none' ? !m.site : m.site === site))
    && (!online || m.online === (online === '1'))
    && (!needle || [m.name, m.slug, m.kind, ...m.aliases, m.role, m.os, m.cpu, m.gpu, m.owner, m.site].some((x) => x && x.toLowerCase().includes(needle))));
  const filtered = !!(kind || site || online || q);
  const only = (patch: Record<string, string>) => () => set({ kind: '', site: '', online: '', q: '', ...patch });
  const [adding, setAdding] = useState(false);

  return (
    <Stack>
      <PageHeader title="Machines" description="What each device and network is, and which projects live or run on it."
        actions={<Button onClick={() => setAdding(true)}>Add a machine</Button>} />
      <AddMachine opened={adding} onClose={() => setAdding(false)} />
      {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
      {t && all.length > 0 && (
        <SimpleGrid cols={{ base: 2, md: 4 }}>
          <StatCard label="Machines" value={t.machines} detail={`${t.devices} devices, ${t.networks} networks`} icon={IconDeviceDesktop} onClick={only({})} active={!filtered} />
          {t.tracked > 0 && <StatCard label="Online" value={t.online} detail={`of ${t.tracked} Tailscale knows`} icon={IconWifi} color="teal" onClick={only({ online: '1' })} active={online === '1'} />}
          {SITES.filter(([k]) => t.by_site[k]).map(([k, label]) => (
            <StatCard key={k} label={label} value={t.by_site[k]} icon={IconDeviceDesktop} color="gray" onClick={only({ site: k })} active={site === k} />
          ))}
        </SimpleGrid>
      )}
      <Group>
        <SegmentedControl value={kind} onChange={(v) => set({ kind: v })}
          data={[{ value: '', label: `All ${t?.machines ?? ''}` }, { value: 'device', label: `Devices ${t?.devices ?? ''}` }, { value: 'network', label: `Networks ${t?.networks ?? ''}` }]} />
        <Select aria-label="Site" placeholder="Any site" clearable value={site || null} data={[...SITES, ['none', 'No site']].map(([value, label]) => ({ value, label }))} onChange={(v) => set({ site: v ?? '' })} />
        <Select aria-label="State" placeholder="Any state" clearable value={online || null} data={[{ value: '1', label: 'Online' }, { value: '0', label: 'Offline' }]} onChange={(v) => set({ online: v ?? '' })} />
        <TextInput aria-label="Search machines" placeholder="Search machines" leftSection={<IconSearch size={16} />} value={q} onChange={(e) => set({ q: e.currentTarget.value })} />
        {filtered && <Button variant="subtle" onClick={only({})}>Clear filters</Button>}
        {all.length > 0 && <Text size="sm" c="dimmed">{filtered ? `${shown.length} of ` : ''}{plural(all.length, 'machine')}</Text>}
      </Group>
      {list.isLoading ? <Skeleton h={200} />
        : !shown.length ? <EmptyState icon={IconDeviceDesktop}>{all.length ? 'No machine matches. Try other words or clear a filter.' : 'No machines yet. Add one, or accept a device Tailscale found (Settings).'}</EmptyState>
        : (
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
            {shown.map((m) => (
              <Card key={m.id} component={Link} to={machinePath(m, all)} padding="md">
                <Group justify="space-between" wrap="nowrap">
                  <Text fw={600} truncate>{m.name}</Text>
                  <Online online={m.online} lastSeen={m.last_seen} />
                </Group>
                {m.role && <Text size="sm" lineClamp={2}>{m.role}</Text>}
                <Text size="xs" c="dimmed" mt={6}>
                  {[m.site && SITE[m.site], cap(m.kind), m.os, m.host_count ? plural(m.host_count, 'project') : 'No projects',
                    m.online === false && m.last_seen && `Last seen ${when(m.last_seen)}`].filter(Boolean).join(' · ')}
                </Text>
              </Card>
            ))}
          </SimpleGrid>
        )}
    </Stack>
  );
}

const KIND_DATA = [{ value: 'device', label: 'Device' }, { value: 'network', label: 'Network' }];

function AddMachine({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState('device');
  const act = useAct('machines');
  const navigate = useNavigate();
  const add = async () => {
    let id = 0;
    const ok = await act(async () => { id = (await api<{ id: number }>('/machines', { method: 'POST', body: JSON.stringify({ name: name.trim(), kind }) })).id; }, 'Machine added');
    if (ok) { onClose(); setName(''); navigate({ pathname: `/machines/${id}`, search: '?tab=specs' }); }
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Add a machine">
      <Stack gap="sm">
        <TextInput label="Name" maxLength={120} value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <SegmentedControl value={kind} onChange={setKind} data={KIND_DATA} />
        <Group><Button disabled={!name.trim()} onClick={add}>Add</Button></Group>
      </Stack>
    </Modal>
  );
}

type NamingBody = { name?: string; aliases?: string[]; kind?: string; description?: string | null };
function Naming({ name, aliases, kind, description, onSave }: { name: string; aliases: string[]; kind: string; description: string | null; onSave: (body: NamingBody) => unknown }) {
  const [n, setN] = useState(name);
  const [a, setA] = useState(aliases);
  const [k, setK] = useState(kind);
  const [d, setD] = useState(description ?? '');
  const changed: NamingBody = {
    ...(n.trim() !== name ? { name: n.trim() } : {}), ...(JSON.stringify(a) !== JSON.stringify(aliases) ? { aliases: a } : {}),
    ...(k !== kind ? { kind: k } : {}), ...(d.trim() !== (description ?? '') ? { description: d.trim() || null } : {}),
  };
  return (
    <Stack gap="sm">
      <TextInput label="Name" maxLength={120} value={n} onChange={(e) => setN(e.currentTarget.value)} />
      <TagsInput label="Aliases" placeholder="Other names" maxTags={10} maxLength={60} value={a} onChange={setA} />
      <SegmentedControl value={k} onChange={setK} data={KIND_DATA} w="fit-content" />
      <Textarea label="Description" autosize minRows={2} maxLength={2000} value={d} onChange={(e) => setD(e.currentTarget.value)} />
      <Group><Button disabled={!n.trim() || !Object.keys(changed).length} onClick={() => onSave(changed)}>Save</Button></Group>
    </Stack>
  );
}

export function MachineDetail() {
  const { ref = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const act = useAct('machines');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [diff, setDiff] = useState<{ rev: number; lines: string[] } | null>(null);
  const item = useQuery({ queryKey: ['machines', 'item', ref], queryFn: () => api<Detail>(`/machines/${encodeURIComponent(ref)}`), retry: false });
  const m = item.data;
  const back = <Anchor component={Link} to={{ pathname: '/machines', search: lastSearch }} size="sm" w="fit-content">All machines</Anchor>;
  const navigate = useNavigate();
  if (item.isLoading) return <Skeleton h={300} />;
  if (!m) return <Stack>{back}<Alert color="red">{(item.error as Error | null)?.message ?? 'That machine is gone or never existed.'}</Alert></Stack>;

  const base = `/machines/${m.id}`;
  const tab = params.get('tab') ?? 'hosts';
  const initial = valuesOf(FIELDS, m);
  initial.site = m.site ?? 'none';
  const save = (changed: Record<string, string | null>) => {
    if (!Object.keys(changed).length) { toast('Nothing changed', 'gray'); return Promise.resolve(); }
    const body = changed.site === 'none' ? { ...changed, site: null } : changed;
    return act(() => api(base, { method: 'PATCH', body: JSON.stringify(body) }), 'Changes saved');
  };
  const restore = (rev: number) => setAsk({
    title: `Restore revision ${rev}?`, confirm: 'Restore',
    body: `The fields of revision ${rev} become current, as a new revision. What you see now stays in the history.`,
    run: () => act(() => api(`${base}/restore`, { method: 'POST', body: JSON.stringify({ rev }) }), `Revision ${rev} restored`),
  });
  const compare = async (rev: number) => {
    try {
      const older = await api<Record<string, unknown>>(`${base}?rev=${rev}`);
      const lines = FIELDS.flatMap((f) => {
        const a = String(older[f.name] ?? '');
        const b = String((m as unknown as Record<string, unknown>)[f.name] ?? '');
        return a === b ? [] : [`${f.label}: ${a || 'empty'} → ${b || 'empty'}`];
      });
      setDiff({ rev, lines });
    } catch (e) { toast((e as Error).message, 'red'); }
  };
  const ts = m.tailscale;
  const facts: [string, string | null | undefined][] = [
    ['Operating system', m.os], ['CPU', m.cpu], ['RAM', m.ram], ['GPU', m.gpu], ['Storage', m.storage], ['Owner', m.owner],
    ['Also called', m.aliases.join(', ')], ['Edited', when(m.updated_at)], ['Revision', String(m.rev)],
  ];
  const tsRows: [string, string | null | undefined][] = ts ? [
    ['State', ts.online ? 'Online' : 'Offline'], ['Last seen', ts.last_seen ? when(ts.last_seen) : 'never'], ['Last synced', when(ts.synced_at)],
    ['Tailscale name', ts.hostname], ['Tailnet name', ts.dns_name], ['System', ts.os], ['Exit node', ts.exit_node ? 'Yes' : 'No'],
    ['Still listed', ts.in_peer_list ? 'Yes' : 'No, not in the last peer list'], ['Tailnet addresses', ts.ips.join(', ')],
  ] : [];
  const rows = (list: [string, string | null | undefined][]) => (
    <Stack gap={6}>
      {list.filter(([, v]) => v).map(([k, v]) => (
        <Group key={k} justify="space-between" wrap="nowrap" align="flex-start">
          <Text size="sm" c="dimmed">{k}</Text><Text size="sm" ta="right" style={{ overflowWrap: 'anywhere' }}>{v}</Text>
        </Group>
      ))}
    </Stack>
  );

  return (
    <Stack>
      {back}
      <PageHeader title={m.name} description={m.role}
        badges={<><Online online={m.online} lastSeen={m.last_seen} /><Badge variant="light">{cap(m.kind)}</Badge>{m.site && <Badge variant="light" color="gray">{SITE[m.site]}</Badge>}</>}
        actions={<Button variant="default" color="red" onClick={() => setAsk({
          title: `Delete ${m.name}?`, confirm: 'Delete', danger: true,
          body: m.hosts.count ? 'A project still names this machine as a location or deployment host: change those first, or the delete is refused.'
            : 'The machine, its links, its Tailscale state and its history go for good (a backup is taken first).',
          run: async () => { if (await act(() => api(base, { method: 'DELETE', body: JSON.stringify({ confirm: true, backup: true }) }), 'Machine deleted')) navigate('/machines'); },
        })}>Delete</Button>} />
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <SectionCard title="Facts">
          {rows(facts)}
          {m.description && <Text size="sm" c="dimmed" mt="sm">{m.description}</Text>}
        </SectionCard>
        <SectionCard title="Tailscale" description="Only this page shows the tailnet addresses.">
          {ts ? rows(tsRows) : <Text size="sm" c="dimmed">Tailscale does not know this machine: no sync has matched it.</Text>}
        </SectionCard>
      </SimpleGrid>
      <Tabs value={tab} onChange={(v) => setParams(v && v !== 'hosts' ? { tab: v } : {}, { replace: true })}>
        <Tabs.List mb="md">
          <Tabs.Tab value="hosts">Hosts ({m.hosts.count})</Tabs.Tab>
          <Tabs.Tab value="specs">Specs</Tabs.Tab>
          <Tabs.Tab value="history">History ({m.history.length})</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="hosts">
          <Stack gap="sm">
            <Text size="xs" c="dimmed">Worked out from the projects whose locations or deployments name this machine. Change them on the project page.</Text>
            {!m.hosts.projects.length && <EmptyState>No project has a location or deployment on this machine.</EmptyState>}
            {m.hosts.projects.map((p) => (
              <Card key={p.slug} padding="sm">
                <Group gap="sm">
                  <Anchor component={Link} to={`/projects/${p.slug}`} fw={600}>{p.title}</Anchor>
                  <Text size="xs" c="dimmed">{p.status} · {p.uses.map((u) => (u === 'location' ? 'code' : 'runs')).join(' and ')}</Text>
                </Group>
                {p.locations.map((l) => <Text key={l.path} size="sm"><Code>{l.path}</Code> {l.note}</Text>)}
                {p.deployments.map((d, i) => (
                  <Text key={i} size="sm">
                    {d.url && (/^https?:\/\//i.test(d.url) ? <Anchor href={d.url} target="_blank" rel="noreferrer">{d.url}</Anchor> : d.url)}
                    {' '}{[d.port != null && `port ${d.port}`, d.container && `container ${d.container}`, d.note].filter(Boolean).join(' · ')}
                  </Text>
                ))}
              </Card>
            ))}
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="specs">
          <Stack>
          <SectionCard title="Name" description="Name, other names, kind and description. A name another machine goes by is refused." h="auto">
            <Naming key={`${m.id}:${m.rev}`} name={m.name} aliases={m.aliases} kind={m.kind} description={m.description ?? null}
              onSave={(body) => act(async () => {
                await api(base, { method: 'PATCH', body: JSON.stringify(body) });
                // The address may have been the old name or slug: go to the id, which does not change.
                navigate({ pathname: `/machines/${m.id}`, search: '?tab=specs' }, { replace: true });
              }, 'Changes saved')} />
          </SectionCard>
          <SectionCard title="Specs" description="Every field is optional: leave what does not apply empty." h="auto">
            <RecordForm key={`${m.id}:${m.rev}`} fields={FIELDS} initial={initial} submit="Save changes" onSave={save} />
          </SectionCard>
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="history">
          <History history={m.history} onRestore={restore} onCompare={compare} />
        </Tabs.Panel>
      </Tabs>
      <Linked domain="machines" id={m.id} />
      <Modal opened={!!diff} onClose={() => setDiff(null)} title={diff ? `Revision ${diff.rev} → current` : ''}>
        <Stack gap={4}>
          {diff?.lines.length ? diff.lines.map((l) => <Text key={l} size="sm">{l}</Text>) : <Text size="sm">No field differs.</Text>}
        </Stack>
      </Modal>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
