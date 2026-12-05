import { Alert, Anchor, Badge, Button, Code, CopyButton, Drawer, Group, Skeleton, Stack, Table, Tabs, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconRobot } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ChannelBoard } from '../components/channels';
import { when } from '../components/records';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { Key, KeyEditor } from './Keys';

interface Tool { tool: string; title?: string; domain: string; readScope: string; alwaysOn?: boolean; general?: boolean; actions: { name: string; scope: string; write?: boolean }[] }
interface AgentKey extends Key { revoked?: boolean; visibleTools: { tool: string; actions: string[] }[]; general?: string[]; calls30d?: number; lastCallAt?: string | null }
interface Agents { endpoint: string; keys: AgentKey[]; tools: Tool[]; recent: { at: string; key?: string; tool?: string; action?: string; ok: boolean }[] }
interface Domain { name: string; enabled: boolean; mcpMode: string }

const VERB: Record<string, string> = { push: 'Push', read: 'Read', suggest: 'Suggest', observe: 'Observe', 'agent-write': 'Agent write', 'api-write': 'API write', publish: 'Publish' };
const hasScope = (granted: string[], required: string) => {
  const domain = required.split(':')[0];
  return granted.some((g) => (g === '*' && !['lifelog', 'papers'].includes(domain)) || g === required || g === `${domain}:*`);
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

const general = (k: AgentKey) => {
  const names = [['hub_overview', 'Overview'], ['hub_briefing', 'Briefing'], ['hub_search', 'Search']].filter(([t]) => k.general?.includes(t)).map(([, n]) => n);
  return names.length === 3 ? 'All three' : names.join(' + ') || 'None';
};

export function Agents() {
  const url = (path: string) => `${window.location.origin}${path}`;
  const q = useQuery({ queryKey: ['keys', 'agents'], queryFn: () => api<Agents>('/agents') });
  const d = useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: Domain[] }>('/domains') });
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'keys' ? 'keys' : 'access';
  const [cell, setCell] = useState<{ id: number; tool: string } | null>(null);
  const error = (q.error || d.error) as Error | null;
  const a = q.data;
  const active = a?.keys.filter((k) => !k.revoked) ?? [];
  const tools = a?.tools.filter((t) => !t.alwaysOn && !t.general) ?? [];
  const domainOf = (name: string) => d.data?.domains.find((x) => x.name === name);
  const key = active.find((k) => k.id === cell?.id);
  const tool = tools.find((t) => t.tool === cell?.tool);
  return (
    <Stack>
      <PageHeader title="Agents" description="What agents may reach, and what each key can do through the agent endpoint." actions={<Button component={Link} to="/keys?new=1">New key</Button>} />
      <Tabs value={tab} onChange={(v) => setParams(v === 'keys' ? { tab: 'keys' } : {}, { replace: true })} keepMounted={false}>
        <Tabs.List mb="md"><Tabs.Tab value="access">Access</Tabs.Tab><Tabs.Tab value="keys">Keys and calls</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="access"><ChannelBoard /></Tabs.Panel>
        <Tabs.Panel value="keys"><Stack>
      {error && <Alert color="red">{error.message}</Alert>}
      {!a || !d.data ? !error && <Skeleton h={200} /> : <>
        <SectionCard title="Key access" action={<Anchor component={Link} to="/agents?tab=access" size="sm">Change domain access</Anchor>}>
          {!active.length || !tools.length ? <EmptyState icon={IconRobot}>No active keys or tools yet.</EmptyState> : (
            <Table.ScrollContainer minWidth={800}>
              <Table withColumnBorders>
                <Table.Thead><Table.Tr>
                  <Table.Th>Key</Table.Th>
                  {tools.map((t) => { const dom = domainOf(t.domain); return <Table.Th key={t.tool}>{t.title || t.domain}<Text size="xs" c="dimmed">Domain: {!dom?.enabled ? 'off' : dom.mcpMode}</Text></Table.Th>; })}
                  <Table.Th>General tools</Table.Th><Table.Th>Calls, 30 days</Table.Th><Table.Th>Last call</Table.Th>
                </Table.Tr></Table.Thead>
                <Table.Tbody>{active.map((k) => (
                  <Table.Tr key={k.id}>
                    <Table.Td><Anchor component={Link} to={`/keys?id=${k.id}`} size="sm">{k.name}</Anchor></Table.Td>
                    {tools.map((t) => { const verbs = access(k, t, domainOf(t.domain)); return (
                      <Table.Td key={t.tool}>
                        <UnstyledButton aria-label={`${k.name}, ${t.title || t.domain}: change access`} onClick={() => setCell({ id: k.id, tool: t.tool })}>
                          <Group gap={4}>{verbs.map((v) => <Badge key={v.verb} variant={v.yes ? 'light' : 'outline'} color={!v.yes ? 'gray' : v.write ? 'orange' : 'teal'} title={v.yes ? 'Yes' : `No: ${v.why}`}>{VERB[v.verb] || v.verb}</Badge>)}</Group>
                          {!verbs.some((v) => v.yes) && verbs[0] && <Text size="xs" c="dimmed">No access: {verbs[0].why}.</Text>}
                        </UnstyledButton>
                      </Table.Td>
                    ); })}
                    <Table.Td>{general(k)}</Table.Td><Table.Td>{k.calls30d ?? 0}</Table.Td><Table.Td>{k.lastCallAt ? when(k.lastCallAt) : 'Never'}</Table.Td>
                  </Table.Tr>
                ))}</Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </SectionCard>
        <SectionCard title="Recent calls" action={<Anchor component={Link} to="/activity?type=agents" size="sm">All agent activity</Anchor>}>
          {!a.recent.length ? <EmptyState>No agent calls yet.</EmptyState> : <Stack gap={4}>{a.recent.slice(0, 15).map((c, i) => <Group key={i} justify="space-between"><Text size="sm">{c.key} · <Code>{c.tool || 'unknown'}{c.action ? `.${c.action}` : ''}</Code></Text><Text size="xs" c={c.ok ? 'dimmed' : 'red'}>{c.ok ? '' : 'Failed · '}{when(c.at)}</Text></Group>)}</Stack>}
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
      <Drawer opened={!!key && !!tool} onClose={() => setCell(null)} position="right" size="md" title={`${key?.name}: ${tool?.title || tool?.domain}`}>
        {key && tool && <KeyEditor key={`${key.id}:${tool.tool}`} k={key} only={tool.domain} onSaved={() => setCell(null)} />}
      </Drawer>
    </Stack>
  );
}
