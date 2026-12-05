import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Badge, Group, Paper, SegmentedControl, Skeleton, Stack, Switch, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '../api';
import { ConfirmModal, type Ask } from './records';
import { SectionCard } from './ui';

interface Domain { name: string; title: string; enabled: boolean; mcpMode: string; mcpTool?: string | boolean | null; confirmOff?: string }

const MCP_WRITE_WARNING = "Agents holding an agent-write or publish scope will be able to change this domain's data.";
const WRITE_WARNING: Record<string, string> = {
    links: 'Agents holding links agent-write can connect and disconnect records of the domains they can read. The records themselves never change.',
    digests: "Agents holding a digests agent-write or publish scope will be able to change digests. Every earlier version is kept.",
    places: 'Agents holding a places suggest scope can file streets into the Needs a name queue, and a places agent-write scope can add and change places and their rules. Every earlier version is kept; deleting and naming the queue stay with you.',
};
WRITE_WARNING.flights = 'Agents holding a flights suggest scope can file found flights into the review queue, and a flights agent-write scope can add flights and change existing ones. Every earlier version is kept; accepting, dismissing and cancelling stay with you.';
WRITE_WARNING.deadlines = 'Agents holding a deadlines agent-write scope can add deadlines, change them and mark them done (a repeating one moves to its next date) or ended. Every earlier version is kept; restoring and anything private, like the reference, stay with you.';
WRITE_WARNING.trips = 'Agents holding a trips agent-write scope can add trips and change them, link and unlink flights, and add, change and remove trip items. Every earlier version of a trip is kept (items have no history); deleting a trip, restoring an older version and accepting or dismissing suggested trips stay with you.';
WRITE_WARNING.projects = 'Agents holding a projects agent-write scope can add projects and change their private fields (status, next step, where the code lives, commands, notes) and append notes. They can draft the public fields (title, summary, page text, links) only while a project is unpublished, and they can never publish, unpublish or delete one. Every earlier version is kept and you can restore it.';
WRITE_WARNING.papers = 'Agents holding a papers agent-write scope can change the facts and brief of a paper, add log entries, and edit, create, move, delete and restore the paper files. Every file change is a git commit under the key\'s name, so nothing is lost, and nothing is pushed to Overleaf. They cannot delete a paper or change its Overleaf link.';
WRITE_WARNING.machines = 'Agents holding a machines agent-write scope can change the fields of a machine (role, system, CPU, RAM, GPU, storage, site, owner, access notes, vault item name). Every earlier version is kept and you can restore it; they cannot add, rename or delete a machine (it follows its device or network entity).';
WRITE_WARNING.preferences = 'Agents holding a preferences agent-write scope can set preferences (create or change them by area and key) and unset them. Unset only hides a preference; every earlier version is kept and you can restore it here. Text that looks like a password, a long number or a key is refused.';
WRITE_WARNING.entities = 'Agents holding an entities agent-write scope can add people, projects, organizations and topics and change them (name, aliases, notes). Every earlier version is kept and you can restore it; they cannot delete an entity.';
WRITE_WARNING.notes = 'Agents holding a notes agent-write scope can add notes, append text to them and change them (title, text, kind, tags, pin). Every earlier version is kept and you can restore it; they cannot delete a note. A [[link]] in the text they write becomes a link in your hub as that agent.';
WRITE_WARNING.lifelog = 'Agents holding a lifelog agent-write scope can add and change episodes, log single observations (always under their own key name as the source) and link or unlink observations. Every earlier version of an episode is kept; forgetting a time range and restoring an older version stay with you.';

// The confirm shown before agents get read and write.
export const writeAsk = (d: { name: string; title: string }, run: () => void): Ask => ({ title: `Let agents change ${d.title}?`, body: WRITE_WARNING[d.name] || MCP_WRITE_WARNING, confirm: 'Allow changes', run });

export const MODES = [{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read' }, { value: 'write', label: 'Read and write' }];
const caption = (d: Domain) => {
  if (!d.enabled) return 'Paused for every key and visitor';
  if (!d.mcpTool) return 'No agent tool yet';
  return { off: 'Agents cannot reach it', read: 'Agents can read', write: 'Agents can read and change it' }[d.mcpMode] || '';
};

// Fixed groups, so a row never moves when its state changes; unlisted domains go under Other.
const GROUPS: [string, string[]][] = [
  ['Daily life', ['lifelog', 'digests', 'deadlines', 'preferences', 'places', 'flights', 'trips']],
  ['Work', ['projects', 'papers', 'machines', 'portfolio']],
  ['Knowledge', ['notes', 'entities', 'links']],
];
const grouped = (domains: Domain[]) => {
  const known = GROUPS.flatMap(([, names]) => names);
  return [...GROUPS, ['Other', domains.map((d) => d.name).filter((n) => !known.includes(n))] as [string, string[]]]
    .map(([title, names]) => ({ title, rows: domains.filter((d) => names.includes(d.name)) }))
    .filter((g) => g.rows.length);
};
// Gray: paused or no access; teal: agents read; orange: agents can change.
const tone = (d: Domain) => (!d.enabled || !d.mcpTool || d.mcpMode === 'off' ? 'gray' : d.mcpMode === 'write' ? 'orange' : 'teal');

// The power switch and agent access of every domain.
export function ChannelBoard() {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: Domain[] }>('/domains'), refetchInterval: 60_000, refetchOnWindowFocus: true });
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
  return (
    <SectionCard title="Channels" description="The switch pauses a domain for every key and visitor; nothing is deleted. The selector sets what agents may do through the MCP endpoint." h="auto">
      {q.error && <Alert color="red">{q.error.message}</Alert>}
      {q.isLoading && <Skeleton h={200} />}
      <Stack gap="md">
        {grouped(q.data?.domains || []).map((g) => (
          <Stack key={g.title} gap={6} role="group" aria-label={g.title}>
            <Text size="xs" fw={700} tt="uppercase" c="dimmed">{g.title}</Text>
            {g.rows.map((d) => (
              <Paper key={d.name} withBorder p="xs" style={{ borderLeft: `4px solid var(--mantine-color-${tone(d)}-6)` }}>
                <Group justify="space-between" gap="sm">
                  <Stack gap={2} align="flex-start" style={{ flex: '1 1 180px' }}>
                    <Text size="sm" fw={600}>{d.title}</Text>
                    <Badge size="sm" variant="light" color={tone(d)} tt="none">{caption(d)}</Badge>
                  </Stack>
                  <Switch w={70} color="teal" checked={d.enabled} disabled={change.isPending} onChange={(e) => power(d, e.currentTarget.checked)} aria-label={`${d.title} power`} label={d.enabled ? 'On' : 'Off'} />
                  <Group w={260} justify="flex-end">
                    {d.mcpTool ? <SegmentedControl size="xs" color={d.mcpMode === 'off' ? undefined : d.mcpMode === 'write' ? 'orange' : 'teal'} value={d.mcpMode} data={MODES} disabled={change.isPending} onChange={(m) => access(d, m)} aria-label={`Agent access for ${d.title}`} /> : <Text size="xs" c="dimmed">No agent tool</Text>}
                  </Group>
                </Group>
              </Paper>
            ))}
          </Stack>
        ))}
      </Stack>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </SectionCard>
  );
}
