import { Alert, Button, Code, CopyButton, Group, Skeleton, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlugConnected } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Ask, ConfirmModal, useAct, when } from '../components/records';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';

interface Grant { id: number; name: string; redirectHosts: string[]; scopes: string[]; createdAt: string; lastUsedAt?: string | null }
interface OAuth { enabled: boolean; resource?: string | null; clients: number; maxClients: number; grants: Grant[] }

export function Apps() {
  const q = useQuery({ queryKey: ['apps'], queryFn: () => api<OAuth>('/oauth/apps') });
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('apps');
  const a = q.data;
  const revoke = (g: Grant) => setAsk({ title: `Revoke ${g.name}?`, body: 'The app loses access at once: its access and refresh tokens stop working. To use it again, connect it again and approve it on the consent page.', confirm: 'Revoke', danger: true,
    run: () => act(() => api(`/oauth/apps/${g.id}`, { method: 'DELETE' }), `${g.name} revoked`) });
  return (
    <Stack>
      <PageHeader title="Apps" description="MCP clients that signed in with OAuth and were approved on the consent page." />
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      <SectionCard title="Connected apps">
        {!a ? <Skeleton h={120} /> : !a.grants.length ? (
          <EmptyState icon={IconPlugConnected}>{a.enabled ? 'No app is connected. Add the connector URL below as a custom connector in an MCP client, then approve it.' : 'OAuth is off. Set HUB_PUBLIC_URL (and ADMIN_KEY) to let MCP clients sign in. API keys work either way.'}</EmptyState>
        ) : (
          <Table.ScrollContainer minWidth={640}>
            <Table>
              <Table.Thead><Table.Tr>{['App', 'Scopes', 'Approved', 'Last used', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
              <Table.Tbody>{a.grants.map((g) => (
                <Table.Tr key={g.id}>
                  <Table.Td>{g.name}{g.redirectHosts.length > 0 && <Text size="xs" c="dimmed">returns to {g.redirectHosts.join(', ')}</Text>}</Table.Td>
                  <Table.Td><Group gap={4}>{g.scopes.map((s) => <Code key={s}>{s}</Code>)}</Group></Table.Td>
                  <Table.Td>{when(g.createdAt)}</Table.Td>
                  <Table.Td>{g.lastUsedAt ? when(g.lastUsedAt) : 'Never'}</Table.Td>
                  <Table.Td><Button color="red" variant="light" size="compact-sm" aria-label={`Revoke ${g.name}`} onClick={() => revoke(g)}>Revoke</Button></Table.Td>
                </Table.Tr>
              ))}</Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </SectionCard>
      {a?.resource && (
        <SectionCard title="Connector URL" description={`The client registers itself, then you approve it. ${a.clients} registered (at most ${a.maxClients}).`}>
          <Group>
            <TextInput readOnly aria-label="MCP endpoint URL" value={a.resource} style={{ flex: 1 }} />
            <CopyButton value={a.resource}>{({ copied, copy }) => <Button variant="default" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
          </Group>
        </SectionCard>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
