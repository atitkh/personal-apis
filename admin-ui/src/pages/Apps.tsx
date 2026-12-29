import { Alert, Button, Checkbox, CopyButton, Fieldset, Group, Skeleton, Stack, Text, TextInput, Card } from '@mantine/core';
import { IconPlugConnected } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useDirtyGuard } from '../components/dirty';
import { Ask, ConfirmModal, useAct, when } from '../components/records';
import { ScopeSummary } from '../components/ScopeSummary';
import { Choice, ScopeGroup } from '../components/ScopeGroup';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { WorkSignalsModal } from '../components/WorkSignals';

interface Grant { id: number; name: string; redirectHosts: string[]; scopes: string[]; createdAt: string; lastUsedAt?: string | null }
interface OAuth { enabled: boolean; resource?: string | null; clients: number; maxClients: number; grants: Grant[] }

function EditAccess({ g, onClose }: { g: Grant; onClose: () => void }) {
  const q = useQuery({ queryKey: ['apps', 'choices'], queryFn: () => api<{ read: Choice[]; write: Choice[] }>('/oauth/choices') });
  const [picked, setPicked] = useState<string[]>(g.scopes);
  const changed = picked.length !== g.scopes.length || picked.some((s) => !g.scopes.includes(s));
  useDirtyGuard(changed);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('apps');
  const read = q.data?.read.filter((c) => c.scope !== '*') ?? [];
  const write = q.data?.write.filter((c) => c.scope !== '*') ?? [];
  const offered = new Set([...read, ...write].map((c) => c.scope));
  // Held scopes whose domain is switched off are not offered; show them so they can still be removed.
  const other = q.data ? g.scopes.filter((s) => !offered.has(s)).map((s) => ({ scope: s, label: 'Switched off now', checked: true })) : [];
  const save = async () => { if (await act(() => api(`/oauth/apps/${g.id}`, { method: 'PATCH', body: JSON.stringify({ scopes: picked }) }), 'Access changed')) onClose(); };
  const submit = () => {
    const writes = write.filter((c) => picked.includes(c.scope) && !g.scopes.includes(c.scope));
    if (!writes.length) return void save();
    setAsk({ title: `Let ${g.name} make changes?`, body: `This adds: ${writes.map((c) => c.label).join(', ')}.`, confirm: 'Allow', run: save });
  };
  return (
    <DetailModal title={`Access for ${g.name}`} onClose={onClose} size="min(640px, 94vw)">
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      {!q.data ? <Skeleton h={240} /> : (
        <Stack>
          <Text size="sm" c="dimmed">Changes apply on the app's next call. For new tools to appear, you may need to refresh the connector in the app.</Text>
          <Checkbox.Group value={picked} onChange={setPicked}>
            <Stack>
              <Fieldset legend="It may read"><ScopeGroup list={read} setPicked={setPicked} /></Fieldset>
              <Fieldset legend="It may change"><Text size="xs" c="dimmed" mb="xs">Changes also need the domain set to Read and write under Agents, Access.</Text><ScopeGroup list={write} setPicked={setPicked} /></Fieldset>
              {!!other.length && <Fieldset legend="Also has"><ScopeGroup list={other} setPicked={setPicked} /></Fieldset>}
            </Stack>
          </Checkbox.Group>
          <Group justify="flex-end"><Button disabled={!changed || !picked.length} onClick={submit}>Save access</Button></Group>
        </Stack>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </DetailModal>
  );
}

export function Apps() {
  const [editing, setEditing] = useState<Grant | null>(null);
  const [signals, setSignals] = useState<Grant | null>(null);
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
          <Stack gap="sm">
            {a.grants.map((g) => (
              <Card key={g.id} withBorder padding="md" shadow="none">
                <Stack gap="xs">
                  <Group justify="space-between" align="flex-start">
                    <div style={{ minWidth: 0 }}>
                      <Text fw={600}>{g.name}</Text>
                      {g.redirectHosts.length > 0 && <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>returns to {g.redirectHosts.join(', ')}</Text>}
                      <Text size="xs" c="dimmed">approved {when(g.createdAt)} · last used {g.lastUsedAt ? when(g.lastUsedAt) : 'never'}</Text>
                    </div>
                    <Group gap="xs"><Button variant="subtle" size="compact-sm" aria-label={`Work signals of ${g.name}`} onClick={() => setSignals(g)}>Work signals</Button><Button variant="light" size="compact-sm" aria-label={`Edit access for ${g.name}`} onClick={() => setEditing(g)}>Edit access</Button><Button color="red" variant="light" size="compact-sm" aria-label={`Revoke ${g.name}`} onClick={() => revoke(g)}>Revoke</Button></Group>
                  </Group>
                  <ScopeSummary scopes={g.scopes} />
                </Stack>
              </Card>
            ))}
          </Stack>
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
      {/* The name the activity log uses for an app (services/oauth.js) */}
      {signals && <WorkSignalsModal agent={`oauth: ${signals.name}`} name={signals.name} onClose={() => setSignals(null)} />}
      {editing && <EditAccess g={editing} onClose={() => setEditing(null)} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
