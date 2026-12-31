import { Alert, Badge, Button, Checkbox, Code, CopyButton, Group, Modal, Skeleton, Stack, Text, TextInput, Card, SimpleGrid, Switch } from '@mantine/core';
import { DetailModal } from '../components/DetailModal';
import { IconKey, IconPlus } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Ask, ConfirmModal, toast, useAct, when } from '../components/records';
import { ScopeSummary } from '../components/ScopeSummary';
import { EmptyState, PageHeader } from '../components/ui';
import { CATALOGUE, explain, ScopeDef } from '../shell/scopeCatalogue';

export interface Key { id: number; name: string; scopes: string[]; key_prefix: string; created_at: string; last_used_at?: string | null; revoked_at?: string | null }
interface Call { at: string; tool?: string; action?: string; ok: boolean }

const KNOWN = new Set(CATALOGUE.flatMap((d) => [...d.scopes.map((s) => s.scope), `${d.domain}:*`]));
export const Chips = ({ scopes }: { scopes: string[] }) => (
  <Group gap={4}>{scopes.map((s) => { const e = explain(s); return <Badge key={s} variant="light" color={e.write ? 'orange' : 'brand'} title={`${s}. ${e.text}`} tt="none">{e.domain === '*' ? 'Everything' : `${e.title}: ${e.label.toLowerCase()}`}</Badge>; })}</Group>
);

/** Scope checkboxes; `only` limits them to one domain. Unknown scopes are kept and editable as text. */
interface Use { id: Key['id']; calls30d?: number; lastCallAt?: string | null; visibleTools: { tool: string; actions: string[] }[] }

interface Conn { name: string; title: string | null; scope: string; mode: string }
/** Connector scopes (mcp-<name>:read and :agent-write) come from the connectors list, not the fixed catalogue. */
const useConnectorScopes = () => {
  const q = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Conn[] }>('/connectors'), staleTime: 30000 });
  return q.data?.connectors || [];
};

export function ScopePicker({ value, onChange, only }: { value: string[]; onChange: (v: string[]) => void; only?: string }) {
  const conns = useConnectorScopes();
  const connScopes = new Set(conns.flatMap((c) => [`${c.scope}:read`, `${c.scope}:agent-write`]));
  const [other, setOther] = useState(() => value.filter((s) => s !== '*' && !KNOWN.has(s) && !s.startsWith('mcp-')).join(', '));
  const star = value.includes('*');
  // "*" does not reach the sensitive domains and levels.
  const covered = (s: string) => star && !/^((lifelog|papers|health):|now:(where|\*)$)/.test(s);
  const toggle = (s: string, on: boolean) => onChange(on ? [...value, s] : value.filter((x) => x !== s));
  const box = (d: ScopeDef) => <Checkbox key={d.scope} checked={covered(d.scope) || value.includes(d.scope)} disabled={covered(d.scope)} onChange={(e) => toggle(d.scope, e.currentTarget.checked)}
    label={<>{d.label} {d.write && <Badge size="xs" color="orange" variant="light">changes data</Badge>}</>} description={d.text} />;
  return (
    <Stack gap="md">
      {CATALOGUE.filter((d) => !only || d.domain === only).map((d) => (
        <Stack key={d.domain} gap={6}>
          <Text fw={600} size="sm">{d.title}</Text>
          {d.scopes.map(box)}
          {box({ scope: `${d.domain}:*`, label: `Everything in ${d.title}`, text: 'Includes actions added later.', write: true })}
        </Stack>
      ))}
      {conns.filter((c) => !only || c.scope === only).length > 0 && (
        <Stack gap={6}>
          {!only && <><Text fw={600} size="sm">Connectors</Text>
          <Text size="xs" c="dimmed">Tools of other MCP servers the hub relays. "All access" does not include them.</Text></>}
          {conns.filter((c) => !only || c.scope === only).map((c) => (
            <Stack key={c.name} gap={4}>
              <Checkbox checked={value.includes(`${c.scope}:read`)} onChange={(e) => toggle(`${c.scope}:read`, e.currentTarget.checked)} label={`${c.title || c.name}: read tools`} />
              <Checkbox checked={value.includes(`${c.scope}:agent-write`)} onChange={(e) => toggle(`${c.scope}:agent-write`, e.currentTarget.checked)}
                label={<>{c.title || c.name}: tools that change things <Badge size="xs" color="orange" variant="light">changes data</Badge></>}
                description={c.mode === 'write' ? undefined : 'The connector is not in Read and write mode yet.'} />
            </Stack>
          ))}
        </Stack>
      )}
      {!only && <>
        <Checkbox checked={star} onChange={(e) => toggle('*', e.currentTarget.checked)} label="All access" description={explain('*').text} />
        <TextInput label="Other scopes (optional)" description="Comma separated, as domain:action or domain:*." value={other} onChange={(e) => {
          const text = e.currentTarget.value;
          setOther(text);
          onChange([...value.filter((s) => s === '*' || KNOWN.has(s) || connScopes.has(s) || s.startsWith('mcp-')), ...text.split(',').map((s) => s.trim()).filter(Boolean)]);
        }} />
      </>}
    </Stack>
  );
}

/** Rename and re-scope a live key. Giving it every scope asks first. */
export function KeyEditor({ k, only, onSaved }: { k: Key; only?: string; onSaved: () => void }) {
  const [name, setName] = useState(k.name);
  const [scopes, setScopes] = useState(k.scopes);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('keys');
  const body: { name?: string; scopes?: string[]; confirm_all?: boolean } = {};
  if (!only && name.trim() !== k.name) body.name = name.trim();
  if ([...scopes].sort().join() !== [...k.scopes].sort().join()) body.scopes = scopes;
  const patch = async (extra: object) => { if (await act(() => api(`/keys/${k.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, ...extra }) }), 'Key saved')) onSaved(); };
  const save = () => {
    if (!only && !name.trim()) return toast('Give the key a name.', 'red');
    if (!scopes.length) return toast('Pick at least one thing the key may do.', 'red');
    if (scopes.includes('*') && !k.scopes.includes('*')) return setAsk({ title: 'Give this key all access?', body: '"All access" lets this key use every domain and every action, including ones added later, and change data.', confirm: 'Give all access', danger: true, run: () => patch({ confirm_all: true }) });
    return patch({});
  };
  return (
    <Stack>
      {!only && <TextInput label="Name" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} description="One active key per name. Earlier agent calls stay under the old name after a rename." />}
      <ScopePicker value={scopes} onChange={setScopes} only={only} />
      <Text size="xs" c="dimmed">Changes apply on the key's next call. The key itself does not change.</Text>
      <Group justify="flex-end"><Button onClick={save} disabled={!Object.keys(body).length}>Save changes</Button></Group>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}

function Calls({ id }: { id: number }) {
  const q = useQuery({ queryKey: ['keys', id, 'calls'], queryFn: () => api<{ calls: Call[] }>(`/keys/${id}/calls?limit=15`) });
  if (q.error) return <Alert color="red">{(q.error as Error).message}</Alert>;
  if (!q.data) return <Skeleton h={60} />;
  if (!q.data.calls.length) return <Text size="sm" c="dimmed">No agent calls from this key yet. Calls to the /hub REST routes only update "Last used".</Text>;
  return <Stack gap={4}>{q.data.calls.map((c, i) => <Group key={i} justify="space-between"><Code>{c.tool || 'unknown'}{c.action ? `.${c.action}` : ''}</Code><Text size="xs" c={c.ok ? 'dimmed' : 'red'}>{c.ok ? '' : 'Failed · '}{when(c.at)}</Text></Group>)}</Stack>;
}

// The secret lives only in this component's state and is gone when it unmounts. It is not cached, stored or logged.
function CreateKey({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [made, setMade] = useState<{ name: string; key: string; scopes: string[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('keys');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('Give the key a name: the service that will use it.');
    if (!scopes.length) return setError('Pick at least one thing the key may do.');
    setBusy(true);
    setError('');
    await act(async () => setMade(await api('/keys', { method: 'POST', body: JSON.stringify({ name: name.trim(), scopes }) })), 'Key created');
    setBusy(false);
  };
  const close = () => (made && !copied ? setAsk({ title: 'Close without copying the key?', body: 'It cannot be shown again. You would have to revoke it and create another.', confirm: 'Close anyway', danger: true, run: onClose }) : onClose());
  return (
    <Modal opened onClose={close} size="lg" closeOnClickOutside={false} title={made ? `Key created: ${made.name}` : 'Create key'}>
      {made ? (
        <Stack>
          <Alert color="orange">Copy it now. The hub keeps only a fingerprint of it, so it is not shown again.</Alert>
          <TextInput readOnly aria-label="API key" value={made.key} onFocus={(e) => e.currentTarget.select()} styles={{ input: { fontFamily: 'monospace' } }} />
          <CopyButton value={made.key}>{({ copied: done, copy }) => <Button onClick={() => { copy(); setCopied(true); }}>{done ? 'Key copied' : 'Copy key'}</Button>}</CopyButton>
          <Chips scopes={made.scopes} />
          <Text size="sm">Send it as <Code>Authorization: Bearer &lt;key&gt;</Code>.</Text>
          <Group justify="flex-end"><Button variant="default" onClick={close}>Done</Button></Group>
        </Stack>
      ) : (
        <form onSubmit={submit}>
          <Stack>
            <TextInput label="Name" maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.currentTarget.value)} description="The service that will use it, for example openclaw. One active key per name." />
            <Text size="sm" c="dimmed">Give each service only what it needs. Agents also need the domain switched on and agent access allowed.</Text>
            <ScopePicker value={scopes} onChange={setScopes} />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end"><Button type="submit" loading={busy}>Create key</Button></Group>
          </Stack>
        </form>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Modal>
  );
}

export function Keys() {
  const [params, setParams] = useSearchParams();
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('keys');
  const q = useQuery({ queryKey: ['keys'], queryFn: () => api<{ keys: Key[] }>('/keys') });
  const open = q.data?.keys.find((k) => String(k.id) === params.get('id'));
  const agents = useQuery({ queryKey: ['keys', 'agents'], queryFn: () => api<{ keys: Use[] }>('/agents') });
  const useOf = (id: Key['id']) => agents.data?.keys.find((u) => u.id === id);
  const openUse = open && !open.revoked_at ? useOf(open.id) : undefined;
  const close = () => setParams({});
  const [revokedToo, setRevokedToo] = useState(false);
  const live = q.data?.keys.filter((k) => !k.revoked_at) ?? [];
  const shown = revokedToo ? q.data?.keys ?? [] : live;
  const revoke = (k: Key) => setAsk({ title: `Revoke ${k.name}?`, body: 'Anything using this key loses access at once. This cannot be undone. To give access again, create a new key.', confirm: 'Revoke key', danger: true,
    run: async () => { if (await act(() => api(`/keys/${k.id}`, { method: 'DELETE' }), `Key ${k.name} revoked`)) close(); } });
  return (
    <Stack>
      <PageHeader title="API keys" description="One key per service, limited to what you pick." actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setParams({ new: '1' })}>Create key</Button>} />
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      {!q.data ? <Skeleton h={160} /> : !q.data.keys.length ? <EmptyState icon={IconKey}>No keys yet.</EmptyState> : (
        <Stack gap="sm">
          <Group justify="space-between">
            <Text size="sm" c="dimmed">{live.length} active</Text>
            {live.length < q.data.keys.length && <Switch label={`Show revoked (${q.data.keys.length - live.length})`} checked={revokedToo} onChange={(e) => setRevokedToo(e.currentTarget.checked)} />}
          </Group>
          {!shown.length && <EmptyState icon={IconKey}>No active keys.</EmptyState>}
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="sm">
            {shown.map((k) => (
              <Card key={k.id} padding="md">
                <Stack gap="xs">
                  <Group justify="space-between" wrap="nowrap">
                    <Button variant="subtle" size="compact-md" px={0} onClick={() => setParams({ id: String(k.id) })}>{k.name}</Button>
                    <Badge color={k.revoked_at ? 'red' : 'teal'} variant="light">{k.revoked_at ? 'Revoked' : 'Active'}</Badge>
                  </Group>
                  <Text size="xs" c="dimmed"><Code>{k.key_prefix}…</Code> · last used {k.last_used_at ? when(k.last_used_at) : 'never'} · {agents.data ? (useOf(k.id)?.calls30d ?? 0) : '—'} agent calls in 30 days</Text>
                  <ScopeSummary scopes={k.scopes} />
                </Stack>
              </Card>
            ))}
          </SimpleGrid>
        </Stack>
      )}
      {!!open && (
        <DetailModal title={open?.name} onClose={close} size="min(760px, 94vw)">
        {open && (
          <Stack key={open.id}>
            <Text size="sm">Created {when(open.created_at)} · starts with <Code>{open.key_prefix}…</Code> · last used {open.last_used_at ? when(open.last_used_at) : 'never'}</Text>
            {open.revoked_at ? <>
              <Alert color="red">Revoked {when(open.revoked_at)}. A revoked key cannot be edited.</Alert>
              <Chips scopes={open.scopes} />
            </> : <KeyEditor k={open} onSaved={() => {}} />}
            {openUse && (
              <>
                <Text size="sm">{openUse.calls30d ?? 0} agent calls in 30 days{openUse.lastCallAt ? `, last ${when(openUse.lastCallAt)}` : ''}</Text>
                <Text fw={600}>Through the agent endpoint, right now</Text>
                {openUse.visibleTools.length ? <Stack gap={4}>{openUse.visibleTools.map((t) => <Text key={t.tool} size="sm"><Code>{t.tool}</Code> {t.actions.join(', ')}</Text>)}</Stack> : <Text size="sm" c="dimmed">This key reaches no agent tools.</Text>}
              </>
            )}
            <Text fw={600}>Recent agent calls</Text>
            <Calls id={open.id} />
            {!open.revoked_at && <Button color="red" variant="light" onClick={() => revoke(open)}>Revoke key</Button>}
          </Stack>
        )}
        </DetailModal>
      )}
      {params.get('new') && <CreateKey onClose={close} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
