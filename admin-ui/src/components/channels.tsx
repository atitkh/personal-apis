import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Group, Paper, SegmentedControl, Skeleton, Stack, Switch, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '../api';
import { ConfirmModal, type Ask } from './records';
import { Link } from 'react-router-dom';
import { SectionCard } from './ui';

interface Domain { name: string; title: string; enabled: boolean; mcpMode: string; mcpTool?: string | boolean | null; confirmOff?: string }

const MCP_WRITE_WARNING = "Agents holding an agent-write or publish scope will be able to change this domain's data.";
const WRITE_WARNING: Record<string, string> = {
    links: 'Agents holding links agent-write can connect and disconnect records of the domains they can read. The records themselves never change.',
    digests: "Agents holding a digests agent-write or publish scope will be able to change digests. Every earlier version is kept.",
    places: 'Agents holding a places suggest scope can file streets into the Needs a name queue, and a places agent-write scope can add and change places and their rules. Every earlier version is kept; deleting and naming the queue stay with you.',
};
WRITE_WARNING.screens = 'Agents holding the screens Show things scope, and switched on under Settings, Live screens, can put pictures, outfits, trips, flights, lists, projects and deadlines on your live screens. They cannot read a screen or approve anything.';
WRITE_WARNING.flights = 'Agents holding a flights suggest scope can file found flights into the review queue, and a flights agent-write scope can add flights and change existing ones. Every earlier version is kept; accepting, dismissing and cancelling stay with you.';
WRITE_WARNING.deadlines = 'Agents holding a deadlines agent-write scope can add deadlines, change them and mark them done (a repeating one moves to its next date) or ended. Every earlier version is kept; restoring and anything private, like the reference, stay with you.';
WRITE_WARNING.trips = 'Agents holding a trips agent-write scope can add trips and change them, link and unlink flights, and add, change and remove trip items. Every earlier version of a trip is kept (items have no history); deleting a trip, restoring an older version and accepting or dismissing suggested trips stay with you.';
WRITE_WARNING.projects = 'Agents holding a projects agent-write scope can add projects and change their private fields (status, next step, where the code lives, commands, notes) and append notes. They can draft the public fields (title, summary, page text, links) only while a project is unpublished, and they can never publish, unpublish or delete one. Every earlier version is kept and you can restore it.';
WRITE_WARNING.papers = 'Agents holding a papers agent-write scope can change the facts and brief of a paper, add log entries, and edit, create, move, delete and restore the paper files. Every file change is a git commit under the key\'s name, so nothing is lost, and nothing is pushed to Overleaf. They cannot delete a paper or change its Overleaf link.';
WRITE_WARNING.machines = 'Agents holding a machines agent-write scope can change the fields of a machine (role, system, CPU, RAM, GPU, storage, site, owner, access notes, vault item name). Every earlier version is kept and you can restore it; they cannot add, rename or delete a machine (it follows its device or network entity).';
WRITE_WARNING.preferences = 'Agents holding a preferences agent-write scope can set preferences (create or change them by area and key) and unset them. Unset only hides a preference; every earlier version is kept and you can restore it here. Text that looks like a password, a long number or a key is refused.';
WRITE_WARNING.entities = 'Agents holding an entities agent-write scope can add people, projects, organizations and topics and change them (name, aliases, notes). Every earlier version is kept and you can restore it; they cannot delete an entity.';
WRITE_WARNING.notes = 'Agents holding a notes agent-write scope can add notes, append text to them and change them (title, text, kind, tags, pin). Every earlier version is kept and you can restore it; they cannot delete a note. A [[link]] in the text they write becomes a link in your hub as that agent.';
WRITE_WARNING.wardrobe = 'Agents holding a wardrobe agent-write scope can add and change items, retire and restore them, build and arrange outfits, log wears and upload item photos (the background is removed unless they ask otherwise). Every earlier version of an item is kept. They cannot delete anything: they can only suggest deletes, which you approve. Suggestions (agent-propose) work even while the domain is on Read only.';
WRITE_WARNING.vehicles = 'Agents holding a vehicles agent-write scope can add fill-ups, service records and odometer readings, and add or replace a vehicle photo (the old one is not kept). They cannot change or delete anything directly, or add a car: they suggest those and you approve. Suggestions work even while the domain is on Read only.';
WRITE_WARNING.lifelog = 'Agents holding a lifelog agent-write scope can add and change episodes, log single observations (always under their own key name as the source) and link or unlink observations. Every earlier version of an episode is kept; forgetting a time range and restoring an older version stay with you.';

// The confirm shown before agents get read and write.
export const writeAsk = (d: { name: string; title: string }, run: () => void): Ask => ({ title: `Let agents change ${d.title}?`, body: WRITE_WARNING[d.name] || MCP_WRITE_WARNING, confirm: 'Allow changes', run });

export const MODES = [{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read' }, { value: 'write', label: 'Read and write' }];
const SCREEN_CAPTION: Record<string, string> = { off: 'Agents cannot reach them', read: 'Agents can see which screens are on', write: 'Agents can show things on them' };
const caption = (d: Domain) => {
  if (!d.enabled) return 'Paused for every key and visitor';
  if (!d.mcpTool) return 'No agent tool yet';
  if (d.name === 'screens') return SCREEN_CAPTION[d.mcpMode] || '';
  return { off: 'Agents cannot reach it', read: 'Agents can read', write: 'Agents can read and change it' }[d.mcpMode] || '';
};

// Fixed groups, so a row never moves when its state changes; unlisted domains go under Other.
const GROUPS: [string, string[]][] = [
  ['Daily life', ['lifelog', 'digests', 'deadlines', 'preferences', 'places', 'flights', 'trips', 'wardrobe', 'vehicles']],
  ['Work', ['projects', 'papers', 'machines', 'portfolio', 'screens']],
  ['Knowledge', ['notes', 'entities', 'links']],
];
const grouped = (domains: Domain[]) => {
  const known = GROUPS.flatMap(([, names]) => names);
  return [...GROUPS, ['Other', domains.map((d) => d.name).filter((n) => !known.includes(n))] as [string, string[]]]
    .map(([title, names]) => ({ title, rows: domains.filter((d) => names.includes(d.name)) }))
    .filter((g) => g.rows.length);
};
// One hue per domain, as on the old board.
const HUES: Record<string, string> = { digests: 'amber', portfolio: 'cobalt', flights: 'teal', places: 'plum', deadlines: 'rose', preferences: 'brick', trips: 'indigo', lifelog: 'moss', entities: 'sky', notes: 'lime', links: 'neutral', projects: 'cobalt', papers: 'plum', machines: 'teal', wardrobe: 'rose', vehicles: 'amber' };
const reach = (d: Domain) => (!d.enabled ? 'off' : !d.mcpTool ? 'none' : d.mcpMode);

const useDomains = () => useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: Domain[] }>('/domains'), refetchInterval: 60_000, refetchOnWindowFocus: true });

// The one-line summary on the Overview.
export function AccessSummary() {
  const q = useDomains();
  const all = q.data?.domains || [];
  const on = all.filter((d) => d.enabled).length;
  const writable = all.filter((d) => reach(d) === 'write').length;
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" gap="sm">
        <Text size="sm" c={q.error ? 'red' : undefined}>{q.error ? q.error.message : q.data ? `${on} of ${all.length} domains on, ${writable} writable by agents` : 'Loading domain access'}</Text>
        <Button component={Link} to="/agents?tab=access" variant="default" size="xs">Manage access</Button>
      </Group>
    </Paper>
  );
}

// The power switch and agent access of every domain: a cable from its data to the agents.
interface Conn { id: number; name: string; title: string | null; mode: 'off' | 'read' | 'write'; tools: number; exposed: number }
const CONN_WRITE = 'Agents and apps holding this connector\'s write scope will be able to call its approved write tools. These change things on another server, and the hub cannot undo them or keep earlier versions.';

// Connectors (the MCP relay) on the same board: their mode is the access setting, there is no separate power switch.
function ConnectorRows() {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Conn[] }>('/connectors') });
  const set = useMutation({
    mutationFn: ({ id, mode }: { id: number; mode: string }) => api(`/connectors/${id}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['connectors'] }),
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not change the connector', message: e.message }),
  });
  const list = q.data?.connectors || [];
  if (!list.length) return null;
  const change = (c: Conn, mode: string) => {
    const run = () => set.mutate({ id: c.id, mode });
    if (mode === 'write' && c.mode !== 'write') setAsk({ title: `Let agents change things through ${c.title || c.name}?`, body: CONN_WRITE, confirm: 'Allow changes', run });
    else run();
  };
  return (
    <Stack gap={6} role="group" aria-label="Connectors">
      <Text size="xs" fw={700} tt="uppercase" c="dimmed">Connectors</Text>
      {list.map((c) => (
        <div key={c.id} className="channel" data-reach={c.mode} data-hue="neutral">
          <div className="ch-name">
            <Text size="sm" fw={600}><span className="ch-swatch" aria-hidden="true" />{c.title || c.name}</Text>
            <Text size="xs" c="dimmed">{c.exposed} of {c.tools} tools offered</Text>
          </div>
          <div className="ch-route">
            <div className="ch-cable" aria-hidden="true"><i className="ch-plug" /><i className="ch-wire" /><i className="ch-plug ch-dst" /><span>Agents</span></div>
            <Text size="xs" c="dimmed">{{ off: 'Agents cannot reach it', read: 'Agents can use its read tools', write: 'Agents can use its read and write tools' }[c.mode]}</Text>
          </div>
          <div className="ch-mode">
            <SegmentedControl size="xs" fullWidth color={c.mode === 'off' ? undefined : c.mode === 'write' ? 'orange' : 'teal'} value={c.mode} data={MODES} disabled={set.isPending} onChange={(m) => change(c, m)} aria-label={`${c.title || c.name} connector access`} />
          </div>
        </div>
      ))}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}

export function ChannelBoard() {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useDomains();
  // Record counts come from the overview data; the board works without them.
  const counts = useQuery({ queryKey: ['overview'], queryFn: () => api<{ domains: { name: string; records: number | null; label?: string }[] }>('/overview') });
  const change = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api(path, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['domains'] }), qc.invalidateQueries({ queryKey: ['overview'] })]),
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not change the domain', message: e.message }),
  });
  const power = (d: Domain, enabled: boolean) => {
    const run = () => change.mutate({ path: `/domains/${d.name}`, body: { enabled } });
    if (!enabled && d.confirmOff) setAsk({ title: `Turn off ${d.title}?`, body: d.confirmOff, confirm: 'Turn off', run });
    else run();
  };
  const access = (d: Domain, mode: string) => {
    const run = () => change.mutate({ path: `/domains/${d.name}/mcp`, body: { mode } });
    if (mode === 'write' && d.mcpMode !== 'write') setAsk(writeAsk(d, run));
    else run();
  };
  const data = (d: Domain) => {
    const c = counts.data?.domains.find((x) => x.name === d.name);
    return c?.records == null ? 'Data' : `${c.records.toLocaleString()} ${c.records === 1 ? 'record' : 'records'}`;
  };
  return (
    <SectionCard title="Domain access" description="The switch pauses a domain for every key and visitor; nothing is deleted. The selector sets what agents may do through the MCP endpoint." h="auto">
      {q.error && <Alert color="red">{q.error.message}</Alert>}
      {q.isLoading && <Skeleton h={200} />}
      <Stack gap="lg">
        {grouped(q.data?.domains || []).map((g) => (
          <Stack key={g.title} gap={6} role="group" aria-label={g.title}>
            <Text size="xs" fw={700} tt="uppercase" c="dimmed">{g.title}</Text>
            {g.rows.map((d) => (
              <div key={d.name} className="channel" data-reach={reach(d)} data-hue={HUES[d.name] || 'neutral'}>
                <div className="ch-name">
                  <Text size="sm" fw={600}><span className="ch-swatch" aria-hidden="true" />{d.title}</Text>
                  <Text size="xs" c="dimmed">{data(d)}</Text>
                </div>
                <div className="ch-route">
                  <div className="ch-cable" aria-hidden="true"><i className="ch-plug" /><i className="ch-wire" /><i className="ch-plug ch-dst" /><span>Agents</span></div>
                  <Text size="xs" c="dimmed">{caption(d)}</Text>
                </div>
                <Switch className="ch-power" color="teal" checked={d.enabled} disabled={change.isPending} onChange={(e) => power(d, e.currentTarget.checked)} aria-label={`${d.title} power`} label={d.enabled ? 'On' : 'Off'} />
                <div className="ch-mode">
                  {d.mcpTool ? <SegmentedControl size="xs" fullWidth color={d.mcpMode === 'off' ? undefined : d.mcpMode === 'write' ? 'orange' : 'teal'} value={d.mcpMode} data={MODES} disabled={change.isPending} onChange={(m) => access(d, m)} aria-label={`Agent access for ${d.title}`} /> : <Text size="xs" c="dimmed">No agent tool</Text>}
                </div>
              </div>
            ))}
          </Stack>
        ))}
        <ConnectorRows />
      </Stack>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </SectionCard>
  );
}
