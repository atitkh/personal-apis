import { Alert, Anchor, Badge, Breadcrumbs, Button, Card, Code, Group, PasswordInput, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { Ask, ConfirmModal, toast, useAct, when } from '../components/records';
import { AppIcon, toolLook } from './connectionsShared';
import './connections.css';

export interface ItemInputs { place: string[]; numbers: { input: string; label: string }[] }
export interface Connector {
  id: number; name: string; title: string | null; prefix: string; url: string; auth_kind: string; auth_header: string | null; mode: 'off' | 'read' | 'write'; personal: boolean; item_inputs: ItemInputs | null;
  scope: string; has_secret: boolean; last_status: string | null; last_error: string | null; last_checked_at: string | null; last_call_at: string | null;
  tools: number; exposed: number; changed: number;
}
export interface CTool {
  id: number; name: string; description: string | null; input_schema: { properties?: Record<string, unknown> } & object; access: 'read' | 'write' | null; suggested_access: 'read' | 'write';
  enabled: boolean; approved: boolean; changed: boolean; gone: boolean; exposed: boolean; lost_inputs?: string[]; approved_def: { description: string | null; input_schema: object } | null;
}

const MODES = [{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read only' }, { value: 'write', label: 'Read and write' }];
const stateOf = (t: CTool) => (t.gone ? ['gone', 'gray'] : t.changed ? ['changed: review', 'orange'] : !t.approved ? ['new: not approved', 'blue'] : t.exposed ? ['offered', 'teal'] : ['approved, off', 'gray']);
const pretty = (o: unknown) => JSON.stringify(o, null, 2);

function Health({ c }: { c: Connector }) {
  if (c.last_error) return <Badge color="red" variant="light" title={c.last_error}>unreachable</Badge>;
  if (c.last_checked_at) return <Badge color="teal" variant="light">reachable</Badge>;
  return <Badge color="gray" variant="light">not checked</Badge>;
}

export function AddConnector({ onClose }: { onClose: () => void }) {
  const act = useAct('connectors');
  const [v, setV] = useState({ name: '', prefix: '', url: '', auth_kind: 'bearer', auth_header: '', secret: '' });
  const set = (k: string, val: string) => setV((p) => ({ ...p, [k]: val }));
  const save = async () => {
    const body: Record<string, string> = { name: v.name.trim(), url: v.url.trim(), auth_kind: v.auth_kind };
    if (v.prefix.trim()) body.prefix = v.prefix.trim();
    if (v.auth_kind === 'header' && v.auth_header.trim()) body.auth_header = v.auth_header.trim();
    if (v.auth_kind !== 'none' && v.secret) body.secret = v.secret;
    if (await act(() => api('/connectors', { method: 'POST', body: JSON.stringify(body) }), 'Connector added. It is off until you approve tools.')) onClose();
  };
  return (
    <DetailModal title="Add a remote MCP server" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <Text size="sm" c="dimmed">A remote MCP server (Streamable HTTP). Nothing is offered to agents until you discover its tools and approve them one by one.</Text>
        <TextInput label="Name" description="Lowercase word, used in the access scope (mcp-name)." value={v.name} onChange={(e) => set('name', e.currentTarget.value)} />
        <TextInput label="Prefix" description="Tools are offered as prefix_tool. Defaults to the name." value={v.prefix} onChange={(e) => set('prefix', e.currentTarget.value)} />
        <TextInput label="URL" placeholder="https://host/mcp" value={v.url} onChange={(e) => set('url', e.currentTarget.value)} />
        <Select label="Sign-in" data={[{ value: 'bearer', label: 'Bearer token' }, { value: 'header', label: 'Custom header' }, { value: 'none', label: 'None' }]} value={v.auth_kind} onChange={(x) => set('auth_kind', x || 'none')} allowDeselect={false} />
        {v.auth_kind === 'header' && <TextInput label="Header name" value={v.auth_header} onChange={(e) => set('auth_header', e.currentTarget.value)} />}
        {v.auth_kind !== 'none' && <PasswordInput label="Credential" description="Stored encrypted. It is never shown again." value={v.secret} onChange={(e) => set('secret', e.currentTarget.value)} autoComplete="off" />}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!v.name.trim() || !v.url.trim()}>Add</Button></Group>
      </Stack>
    </DetailModal>
  );
}

function ToolRow({ t, onDone }: { t: CTool; onDone: () => void }) {
  const act = useAct('connectors');
  const [access, setAccess] = useState<'read' | 'write'>(t.access || t.suggested_access);
  const [open, setOpen] = useState(false);
  const [label, color] = stateOf(t);
  const args = Object.keys(t.input_schema.properties || {});
  const approve = (enabled = true, as: 'read' | 'write' = access) => act(() => api(`/connectors/tools/${t.id}/approve`, { method: 'POST', body: JSON.stringify({ access: as, enabled }) }), 'Approved.').then(onDone);
  // An approved, unchanged tool saves the new access at once; a new or changed one waits for its Approve button.
  const pickAccess = (x: 'read' | 'write') => { setAccess(x); if (t.approved && !t.changed) approve(t.enabled, x); };
  const before = t.approved_def;
  return (
    <Card withBorder radius="md" p="sm">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Group gap="xs"><Code fw={600}>{t.name}</Code><Badge color={color} variant="light">{label}</Badge></Group>
          <Text size="sm" c="dimmed" lineClamp={open ? undefined : 2}>{t.description || 'No description.'}</Text>
          <Text size="xs" c="dimmed">{args.length ? `Arguments: ${args.join(', ')}` : 'No arguments'}</Text>
        </Stack>
        {!t.gone && (
          <Group gap="xs" wrap="nowrap">
            <SegmentedControl size="xs" value={access} onChange={(x) => pickAccess(x as 'read' | 'write')} data={[{ value: 'read', label: 'Read' }, { value: 'write', label: 'Write' }]} />
            {t.approved && !t.changed
              ? <Switch checked={t.enabled} onChange={(e) => (e.currentTarget.checked ? approve(true) : act(() => api(`/connectors/tools/${t.id}/disable`, { method: 'POST' }), 'Switched off.').then(onDone))} aria-label={`Offer ${t.name}`} />
              : <Button size="xs" onClick={() => approve(true)}>{t.changed ? 'Approve change' : 'Approve'}</Button>}
          </Group>
        )}
      </Group>
      {t.suggested_access === 'write' && access === 'read' && <Text size="xs" c="orange" mt={4}>The server did not mark this tool read-only.</Text>}
      {Boolean(t.lost_inputs?.length) && <Text size="xs" c="orange" mt={4}>The input {t.lost_inputs!.join(', ')} is gone. It named the item, so calls to this tool will show the tool only.</Text>}
      <Button variant="subtle" size="compact-xs" mt={4} onClick={() => setOpen(!open)}>{open ? 'Hide' : t.changed ? 'Show before and after' : 'Show full definition'}</Button>
      {open && (
        <SimpleGrid cols={{ base: 1, sm: t.changed && before ? 2 : 1 }} mt="xs">
          {t.changed && before && <div><Text size="xs" fw={600}>Approved before</Text><Code block style={{ maxHeight: 260, overflow: 'auto' }}>{pretty({ description: before.description, input_schema: before.input_schema })}</Code></div>}
          <div><Text size="xs" fw={600}>{t.changed ? 'Offered by the server now' : 'Definition'}</Text><Code block style={{ maxHeight: 260, overflow: 'auto' }}>{pretty({ description: t.description, input_schema: t.input_schema })}</Code></div>
        </SimpleGrid>
      )}
    </Card>
  );
}

// Which inputs name the item a call is about. Written as words: "owner, repo" and "pull_number = PR, issue_number = Issue"
const words = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
function ItemInputsForm({ c, tools, onDone }: { c: Connector; tools: CTool[]; onDone: () => void }) {
  const act = useAct('connectors');
  const was = { place: (c.item_inputs?.place || []).join(', '), numbers: (c.item_inputs?.numbers || []).map((n) => `${n.input} = ${n.label}`).join(', ') };
  const [place, setPlace] = useState(was.place);
  const [numbers, setNumbers] = useState(was.numbers);
  const names = words(place);
  const nums = words(numbers).map((x) => { const [input, label] = x.split('=').map((y) => y.trim()); return { input, label: label || input.replace(/_(number|id|index)$/, '').replace(/_/g, ' ').trim() }; });
  const live = tools.filter((t) => !t.gone);
  const has = (t: CTool, k: string) => Object.prototype.hasOwnProperty.call(t.input_schema.properties || {}, k);
  const hits = names.length ? live.filter((t) => names.every((k) => has(t, k))).length : 0;
  const unknown = [...names, ...nums.map((n) => n.input)].filter((k) => !live.some((t) => has(t, k)));
  const save = () => act(() => api(`/connectors/${c.id}`, { method: 'PATCH', body: JSON.stringify({ item_inputs: { place: names, numbers: nums } }) }), 'Saved.').then(onDone);
  return (
    <Card withBorder radius="md" p="sm">
      <Stack gap="xs">
        <div><Text size="sm" fw={600}>What a call is about</Text><Text size="xs" c="dimmed">The activity log saves only these inputs, so Activity and the live screen can name the item. Everything else in a call stays out. Leave both empty to save nothing.</Text></div>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label="Place" description="Inputs that together say where" placeholder="owner, repo" value={place} onChange={(e) => setPlace(e.currentTarget.value)} />
          <TextInput label="Number" description="Input = the word to show. PR and Issue are matched to tasks." placeholder="pull_number = PR, issue_number = Issue" value={numbers} onChange={(e) => setNumbers(e.currentTarget.value)} />
        </SimpleGrid>
        <Group justify="space-between">
          <Text size="xs" c={unknown.length ? 'orange' : 'dimmed'}>{unknown.length ? `No tool has the input ${unknown.join(', ')}.` : names.length ? `${hits} of ${live.length} tools have the place.` : 'Not set: calls show the tool only.'}</Text>
          <Button size="xs" onClick={save} disabled={place === was.place && numbers === was.numbers}>Save</Button>
        </Group>
      </Stack>
    </Card>
  );
}

// Everything about a server that can change. Only what was changed is sent; an empty token keeps the saved one. Tools and approvals stay.
function DetailsModal({ c, onClose, onSaved }: { c: Connector; onClose: () => void; onSaved: () => void }) {
  const act = useAct('connectors');
  const was = { title: c.title || c.name, url: c.url, prefix: c.prefix, auth_kind: c.auth_kind, auth_header: c.auth_header || '' };
  const [v, setV] = useState({ ...was, secret: '' });
  const set = (k: keyof typeof v, val: string) => setV((p) => ({ ...p, [k]: val }));
  const body: Record<string, string> = {};
  for (const k of Object.keys(was) as (keyof typeof was)[]) if (v[k].trim() !== was[k] && !(k === 'auth_header' && v.auth_kind !== 'header')) body[k] = v[k].trim();
  if (v.auth_kind !== 'none' && v.secret.trim()) body.secret = v.secret.trim();
  const save = async () => {
    if (await act(() => api(`/connectors/${c.id}`, { method: 'PATCH', body: JSON.stringify(body) }), 'Saved.')) { onClose(); onSaved(); }
  };
  return (
    <DetailModal title="Edit details" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <TextInput label="Name" description={<>Shown on the pages. The access scope <Code>{c.scope}</Code> stays, because keys use it.</>} value={v.title} onChange={(e) => set('title', e.currentTarget.value)} />
        <TextInput label="URL" value={v.url} onChange={(e) => set('url', e.currentTarget.value)} />
        <TextInput label="Prefix" description="Tools are offered to agents as prefix_tool." value={v.prefix} onChange={(e) => set('prefix', e.currentTarget.value)} />
        {body.prefix && <Text size="xs" c="orange">Agents see the tools under new names. Instructions that use the old names have to change.</Text>}
        <Select label="Sign-in" data={[{ value: 'bearer', label: 'Bearer token' }, { value: 'header', label: 'Custom header' }, { value: 'none', label: 'None' }]} value={v.auth_kind} onChange={(x) => set('auth_kind', x || 'none')} allowDeselect={false} />
        {v.auth_kind === 'header' && <TextInput label="Header name" value={v.auth_header} onChange={(e) => set('auth_header', e.currentTarget.value)} />}
        {v.auth_kind !== 'none' && <PasswordInput label="New token" description={c.has_secret ? 'Leave empty to keep the saved one. It is never shown.' : 'Stored encrypted. It is never shown again.'} value={v.secret} onChange={(e) => set('secret', e.currentTarget.value)} autoComplete="off" />}
        {body.url && !body.secret && v.auth_kind !== 'none' && c.has_secret && <Text size="xs" c="orange">The saved token will be sent to the new URL.</Text>}
        {body.auth_kind === 'none' && c.has_secret && <Text size="xs" c="orange">The saved token is deleted.</Text>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!Object.keys(body).length || !v.title.trim() || !v.url.trim() || !v.prefix.trim()}>Save and test</Button></Group>
      </Stack>
    </DetailModal>
  );
}

// The page of one MCP server: its tools, their approvals and what agents may use.
export function ConnectorPage() {
  const id = Number(useParams().id);
  const go = useNavigate();
  const act = useAct('connectors');
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ['connectors', 'one', id], queryFn: () => api<{ tool_list: CTool[] } & Connector>(`/connectors/${id}`) });
  const refresh = () => q.refetch();
  const c = q.data;
  const fresh = (c?.tool_list || []).filter((t) => !t.approved && !t.gone && !t.changed);
  const freshRead = fresh.filter((t) => t.suggested_access === 'read');
  const approveNew = (which: 'all' | 'read') => act(() => api(`/connectors/${id}/approve-new`, { method: 'POST', body: JSON.stringify({ which }) }), 'Approved.').then(refresh);
  const run = async (path: string, done: (r: any) => string) => {
    try { const r = await api(`/connectors/${id}/${path}`, { method: 'POST' }); toast(done(r), (r as { ok?: boolean }).ok === false ? 'red' : 'teal'); } catch (e) { toast((e as Error).message, 'red'); }
    await act(async () => {}); refresh();
  };
  return (
    <Stack>
      <Breadcrumbs><Anchor component={Link} to="/connections" size="sm" c="dimmed">Connections</Anchor><Text size="sm" c="dimmed">{c ? c.title || c.name : 'Tools for agents'}</Text></Breadcrumbs>
      {c && editing && <DetailsModal c={c} onClose={() => setEditing(false)} onSaved={() => { refresh(); run('test', (r) => (r.ok ? `Reachable, ${r.tools} tools.` : r.error)); }} />}
      {!c ? (q.error ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={200} />) : (
        <Stack>
          <Group wrap="nowrap"><AppIcon {...toolLook(c)} size={56} /><div><Title order={2} fz={26}>{c.title || c.name}</Title><Text size="sm" c="dimmed">Tools for agents: {c.mode === 'off' ? 0 : c.exposed} of {c.tools} offered, as <Code>{c.prefix}_…</Code></Text></div></Group>
          <Group justify="space-between">
            <Stack gap={2}><Text size="sm"><Code>{c.url}</Code></Text><Text size="xs" c="dimmed">Scope <Code>{c.scope}</Code> · credential {c.has_secret ? 'stored' : 'none'}</Text></Stack>
            <Health c={c} />
          </Group>
          {c.last_error && <Alert color="red" variant="light">{c.last_error}</Alert>}
          <SegmentedControl fullWidth data={MODES} value={c.mode} onChange={(m) => act(() => api(`/connectors/${id}/mode`, { method: 'POST', body: JSON.stringify({ mode: m }) }), 'Updated.').then(refresh)} />
          <Text size="xs" c="dimmed">Off hides every tool. Read only offers only the tools you marked read. {c.last_call_at ? `Last call ${when(c.last_call_at)}.` : 'No calls yet.'}</Text>
          <Switch label="Personal" description="Live screens that leave out personal things show it as “something personal”." checked={c.personal}
            onChange={(e) => act(() => api(`/connectors/${id}`, { method: 'PATCH', body: JSON.stringify({ personal: e.currentTarget.checked }) }), 'Updated.').then(refresh)} />
          {c.tool_list.length > 0 && <ItemInputsForm key={JSON.stringify(c.item_inputs)} c={c} tools={c.tool_list} onDone={refresh} />}
          <Group>
            <Button leftSection={<IconRefresh size={16} />} variant="light" onClick={() => run('discover', (r) => `${r.added.length} new, ${r.changed.length} changed, ${r.gone.length} gone.`)}>Discover tools</Button>
            <Button variant="default" onClick={() => setEditing(true)}>Edit details</Button>
            <Button variant="default" onClick={() => run('test', (r) => (r.ok ? `Reachable, ${r.tools} tools.` : r.error))}>Test connection</Button>
            <Button variant="subtle" color="red" ml="auto" onClick={() => setAsk({ title: 'Remove connector', body: `Remove ${c.name}, its tool approvals and its stored credential? Agents lose these tools at once.`, confirm: 'Remove', danger: true, run: () => api(`/connectors/${id}`, { method: 'DELETE' }).then(() => { go('/connections'); return act(async () => {}, 'Removed.'); }) })}>Remove</Button>
          </Group>
          {fresh.length > 0 && (
            <Alert variant="light" color="blue" title={`${fresh.length} new tool${fresh.length === 1 ? '' : 's'} not approved`}>
              <Group gap="xs">
                <Button size="xs" onClick={() => setAsk({ title: 'Approve all new tools', body: `Approve ${fresh.length} tools: ${freshRead.length} as read and ${fresh.length - freshRead.length} as write, using what the server says about each. Write tools only work while the connector is in Read and write mode and a key holds its write scope. Changed tools are not included.`, confirm: 'Approve all', run: () => approveNew('all') })}>Approve all</Button>
                {freshRead.length > 0 && freshRead.length < fresh.length && <Button size="xs" variant="light" onClick={() => approveNew('read')}>Approve only the {freshRead.length} read tools</Button>}
              </Group>
            </Alert>
          )}
          <Stack gap="xs">
            {c.tool_list.length === 0 && <Text c="dimmed" size="sm">No tools yet. Press Discover tools.</Text>}
            {c.tool_list.map((t) => <ToolRow key={`${t.id}-${t.access}-${t.enabled}-${t.changed}`} t={t} onDone={refresh} />)}
          </Stack>
        </Stack>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
