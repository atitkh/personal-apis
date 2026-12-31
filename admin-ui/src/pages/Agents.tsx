import { Alert, Anchor, Badge, Box, Button, Card, Code, CopyButton, Group, SimpleGrid, Skeleton, Stack, Tabs, Text, TextInput, ThemeIcon, Tooltip, UnstyledButton } from '@mantine/core';
import { IconRobot } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ChannelBoard } from '../components/channels';
import { DetailModal } from '../components/DetailModal';
import { when } from '../components/records';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { WorkSignalsModal } from '../components/WorkSignals';
import { AgentsOverview } from './AgentsOverview';
import { Key, KeyEditor } from './Keys';

interface Tool { tool: string; title?: string; domain: string; readScope: string; alwaysOn?: boolean; general?: boolean; actions: { name: string; scope: string; write?: boolean }[] }
interface AgentKey extends Key { revoked?: boolean; visibleTools: { tool: string; actions: string[] }[]; general?: string[]; calls30d?: number; lastCallAt?: string | null }
interface Agents { endpoint: string; keys: AgentKey[]; tools: Tool[]; recent: { at: string; key?: string; tool?: string; action?: string; ok: boolean }[] }
interface Domain { name: string; enabled: boolean; mcpMode: string }
interface Conn { id: number; name: string; title: string | null; scope: string; mode: 'off' | 'read' | 'write'; exposed: number }

const VERB: Record<string, string> = { push: 'Push', read: 'Read', where: 'Where', suggest: 'Suggest', observe: 'Observe', 'agent-write': 'Agent write', 'api-write': 'API write', publish: 'Publish' };
const hasScope = (granted: string[], required: string) => {
  const domain = required.split(':')[0];
  return granted.some((g) => (g === '*' && !['lifelog', 'papers', 'health'].includes(domain) && required !== 'now:where') || (g === 'now:where' && required === 'now:read') || g === required || g === `${domain}:*`);
};

function access(key: AgentKey, tool: Tool, domain?: Domain) {
  const seen = key.visibleTools.find((v) => v.tool === tool.tool)?.actions ?? [];
  const verbs: { verb: string; scope: string; write?: boolean; yes: boolean; why?: string }[] = [];
  for (const a of tool.actions) {
    const verb = a.scope.split(':')[1];
    let entry = verbs.find((v) => v.verb === verb);
    if (!entry) verbs.push(entry = { verb, scope: a.scope, write: a.write, yes: false });
    if (seen.includes(a.name)) entry.yes = true;
  }
  for (const v of verbs) {
    if (v.yes) continue;
    if (!domain?.enabled) v.why = 'the domain is off';
    else if (domain.mcpMode === 'off') v.why = 'agent access is off';
    else if (!hasScope(key.scopes, tool.readScope)) v.why = `the key has no ${tool.readScope}`;
    else if (!hasScope(key.scopes, v.scope)) v.why = `the key has no ${v.scope}`;
    else if (v.write && domain.mcpMode !== 'write') v.why = 'the domain allows reading only';
    else v.why = 'not offered';
  }
  return verbs;
}

// A connector (relayed MCP server): a key reaches it through its own mcp-<name> scopes; "*" never counts.
function connAccess(k: AgentKey, c: Conn) {
  const has = (a: string) => k.scopes.includes(`${c.scope}:${a}`) || k.scopes.includes(`${c.scope}:*`);
  if (c.mode === 'off') return { color: 'gray', tip: 'The connector is off.', yes: false };
  if (!has('read')) return { color: 'gray', tip: `No access: the key has no ${c.scope}:read`, yes: false };
  if (has('agent-write') && c.mode === 'write') return { color: 'orange', tip: 'Read tools and tools that change things', yes: true };
  return { color: 'teal', tip: has('agent-write') ? 'Read tools (the connector is in read only mode)' : 'Read tools', yes: true };
}

const general = (k: AgentKey) => {
  const names = [['hub_overview', 'Overview'], ['hub_briefing', 'Briefing'], ['hub_search', 'Search']].filter(([t]) => k.general?.includes(t)).map(([, n]) => n);
  return names.length === 3 ? 'All three' : names.join(' + ') || 'None';
};

export function Agents() {
  const url = (path: string) => `${window.location.origin}${path}`;
  const q = useQuery({ queryKey: ['keys', 'agents'], queryFn: () => api<Agents>('/agents') });
  const cq = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Conn[] }>('/connectors') });
  const conns = cq.data?.connectors ?? [];
  const d = useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: Domain[] }>('/domains') });
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab = asked === 'keys' || asked === 'access' ? asked : 'overview';
  const [cell, setCell] = useState<{ id: number; tool: string } | null>(null);
  const [connCell, setConnCell] = useState<{ id: number; conn: number } | null>(null);
  const [signals, setSignals] = useState<string | null>(null);
  const error = (q.error || d.error) as Error | null;
  const a = q.data;
  const active = a?.keys.filter((k) => !k.revoked) ?? [];
  const tools = a?.tools.filter((t) => !t.alwaysOn && !t.general) ?? [];
  const domainOf = (name: string) => d.data?.domains.find((x) => x.name === name);
  const key = active.find((k) => k.id === cell?.id);
  const tool = tools.find((t) => t.tool === cell?.tool);
  return (
    <Stack>
      <PageHeader title="Agents" description="Who works on what, what agents may reach, and what each key can do." actions={tab === 'overview' ? undefined : <Button component={Link} to="/keys?new=1">New key</Button>} />
      <Tabs value={tab} onChange={(v) => setParams(v && v !== 'overview' ? { tab: v } : {}, { replace: true })} keepMounted={false}>
        <Tabs.List mb="md"><Tabs.Tab value="overview">Overview</Tabs.Tab><Tabs.Tab value="access">Access</Tabs.Tab><Tabs.Tab value="keys">Keys and calls</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="overview"><AgentsOverview /></Tabs.Panel>
        <Tabs.Panel value="access"><ChannelBoard /></Tabs.Panel>
        <Tabs.Panel value="keys"><Stack>
      {error && <Alert color="red">{error.message}</Alert>}
      {!a || !d.data ? !error && <Skeleton h={200} /> : <>
        <SectionCard title="Key access" action={<Anchor component={Link} to="/agents?tab=access" size="sm">Change domain access</Anchor>}>
          {!active.length || !tools.length ? <EmptyState icon={IconRobot}>No active keys or tools yet.</EmptyState> : (
            <Stack gap="md">
              <Group gap="md" wrap="wrap">
                <Badge variant="light" color="orange" leftSection={<Box w={8} h={8} style={{ borderRadius: '50%', background: 'var(--mantine-color-orange-6)' }} />}>Can change data</Badge>
                <Badge variant="light" color="teal" leftSection={<Box w={8} h={8} style={{ borderRadius: '50%', background: 'var(--mantine-color-teal-6)' }} />}>Read or suggest</Badge>
                <Badge variant="outline" color="gray" leftSection={<Box w={8} h={8} style={{ borderRadius: '50%', border: '1px solid var(--mantine-color-gray-6)' }} />}>No access</Badge>
                <Text size="xs" c="dimmed">Click a domain to change what a key may do there.</Text>
              </Group>
              <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
                {active.map((k) => (
                  <Card key={k.id} padding="md">
                    <Group justify="space-between" wrap="nowrap" align="flex-start">
                      <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                        <ThemeIcon size={40} radius="md" variant="light"><IconRobot size={22} /></ThemeIcon>
                        <Box style={{ minWidth: 0 }}>
                          <Anchor component={Link} to={`/keys?id=${k.id}`} fw={600} lineClamp={1}>{k.name}</Anchor>
                          <Text size="xs" c="dimmed">{k.lastCallAt ? `Last call ${when(k.lastCallAt)}` : 'Never called'}</Text>
                        </Box>
                      </Group>
                      <Box ta="right" style={{ flex: 'none' }}>
                        <Text fw={700} fz={22} lh={1}>{k.calls30d ?? 0}</Text>
                        <Text size="xs" c="dimmed">calls, 30 days</Text>
                      </Box>
                    </Group>
                    <Group gap={6} mt="md">
                      {tools.map((t) => {
                        const verbs = access(k, t, domainOf(t.domain));
                        const yes = verbs.filter((v) => v.yes);
                        const writes = yes.some((v) => v.write);
                        const color = yes.length === 0 ? 'gray' : writes ? 'orange' : 'teal';
                        const tip = yes.length ? yes.map((v) => VERB[v.verb] || v.verb).join(', ') : `No access: ${verbs[0]?.why ?? 'not offered'}`;
                        return (
                          <Tooltip key={t.tool} label={tip} withArrow multiline maw={260}>
                            <UnstyledButton aria-label={`${k.name}, ${t.title || t.domain}: change access`} onClick={() => setCell({ id: k.id, tool: t.tool })}>
                              <Badge size="lg" radius="md" tt="none" fw={500} variant={yes.length ? 'light' : 'default'} color={color} c={yes.length ? undefined : 'dimmed'} style={{ cursor: 'pointer' }}>{t.title || t.domain}</Badge>
                            </UnstyledButton>
                          </Tooltip>
                        );
                      })}
                    </Group>
                    {conns.length > 0 && (
                      <Group gap={6} mt="xs">
                        {conns.map((c) => {
                          const a = connAccess(k, c);
                          return (
                            <Tooltip key={c.id} label={`${c.title || c.name} (connector): ${a.tip}`} withArrow multiline maw={260}>
                              <UnstyledButton aria-label={`${k.name}, connector ${c.name}: change access`} onClick={() => setConnCell({ id: k.id, conn: c.id })}>
                                <Badge size="lg" radius="md" tt="none" fw={500} variant={a.yes ? 'light' : 'default'} color={a.color} c={a.yes ? undefined : 'dimmed'} style={{ cursor: 'pointer' }}>{c.title || c.name}</Badge>
                              </UnstyledButton>
                            </Tooltip>
                          );
                        })}
                      </Group>
                    )}
                    <Group justify="space-between" mt="sm">
                      <Text size="xs" c="dimmed">General tools: {general(k)}</Text>
                      <Button variant="subtle" size="compact-xs" aria-label={`Work signals of ${k.name}`} onClick={() => setSignals(k.name)}>Work signals</Button>
                    </Group>
                  </Card>
                ))}
              </SimpleGrid>
              <Group gap={6} wrap="wrap">
                <Text size="xs" c="dimmed">Domain modes:</Text>
                {tools.map((t) => { const dom = domainOf(t.domain); const mode = !dom?.enabled ? 'off' : dom.mcpMode; return <Badge key={t.tool} size="sm" variant="dot" color={mode === 'write' ? 'orange' : mode === 'read' ? 'teal' : 'gray'} tt="none">{t.title || t.domain}: {mode}</Badge>; })}
              </Group>
            </Stack>
          )}
        </SectionCard>
        <SectionCard title="Recent calls" action={<Anchor component={Link} to="/activity?type=agents" size="sm">All agent activity</Anchor>}>
          {!a.recent.length ? <EmptyState>No agent calls yet.</EmptyState> : <Stack gap={6}>{a.recent.slice(0, 15).map((c, i) => <Group key={i} justify="space-between" wrap="nowrap"><Text size="sm">{c.key} · <Code>{c.tool || 'unknown'}{c.action ? `.${c.action}` : ''}</Code></Text><Text size="xs" c={c.ok ? 'dimmed' : 'red'}>{c.ok ? '' : 'Failed · '}{when(c.at)}</Text></Group>)}</Stack>}
        </SectionCard>
        <SectionCard title="Endpoint">
          <Group align="end">
            <TextInput readOnly aria-label="MCP endpoint URL" value={url(a.endpoint)} style={{ flex: 1 }} />
            <CopyButton value={url(a.endpoint)}>{({ copied, copy }) => <Button variant="default" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
          </Group>
          <Text fw={600} size="sm" mt="md">Tools and actions</Text>
          {a.tools.map((t) => <Text key={t.tool} size="sm"><Code>{t.tool}</Code> ({t.title}): {t.actions.map((x) => x.write ? `${x.name} (changes data, needs ${x.scope})` : x.name).join(', ')}</Text>)}
        </SectionCard>
      </>}
        </Stack></Tabs.Panel>
      </Tabs>
      {(() => {
        const ck = active.find((k) => k.id === connCell?.id);
        const cc = conns.find((c) => c.id === connCell?.conn);
        return ck && cc ? (
          <DetailModal onClose={() => setConnCell(null)} title={`${ck.name}: ${cc.title || cc.name} (connector)`} size="min(640px, 94vw)">
            <KeyEditor key={`${ck.id}:conn:${cc.id}`} k={ck} only={cc.scope} onSaved={() => setConnCell(null)} />
          </DetailModal>
        ) : null;
      })()}
      {signals && <WorkSignalsModal agent={signals} name={signals} onClose={() => setSignals(null)} />}
      {!!key && !!tool && (
        <DetailModal onClose={() => setCell(null)} title={`${key.name}: ${tool.title || tool.domain}`} size="min(640px, 94vw)">
        {key && tool && <KeyEditor key={`${key.id}:${tool.tool}`} k={key} only={tool.domain} onSaved={() => setCell(null)} />}
        </DetailModal>
      )}
    </Stack>
  );
}
