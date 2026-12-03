import { Alert, Button, Card, Checkbox, Group, Modal, PasswordInput, Select, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface Webhook {
  id: number; name: string; host: string; auth_mode: string; has_secret: boolean; min_severity: string; domains: string[] | null;
  send_resolved: boolean; enabled: boolean; last_status: string | null; last_error: string | null; last_at: string | null;
  pending: number; failed: number; sent_24h: number; created_at: string;
}
interface RunResult { checked: { baseline?: number; new: number; escalated: number; resolved: number }; delivered: { sent: number } }

const SEVERITY = [{ value: 'attention', label: 'Needs attention or urgent' }, { value: 'urgent', label: 'Urgent only' }, { value: 'info', label: 'Everything, also what is coming up' }];
const AUTH = [{ value: 'bearer', label: 'Bearer token (Axis, n8n, ntfy)' }, { value: 'hmac', label: 'Signed body, X-Hub-Signature-256 (Gitea style)' }, { value: 'none', label: 'No authentication' }];
const START = [{ value: 'now', label: 'Start from now: record what exists, send only changes' }, { value: 'send', label: 'Send everything that exists once' }];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function statusLine(w: Webhook) {
  const bits: string[] = [];
  if (!w.enabled) bits.push('Off');
  else if (w.last_status === 'failing') bits.push(`Failing: ${w.last_error || 'no answer'}`);
  else if (w.last_status === 'ok' && w.last_at) bits.push(`Last delivery ${when(w.last_at)}`);
  else bits.push('Nothing sent yet');
  if (w.pending) bits.push(`${w.pending} ${w.pending === 1 ? 'message' : 'messages'} waiting`);
  if (w.failed) bits.push(`${w.failed} failed`);
  if (w.sent_24h) bits.push(`${w.sent_24h} sent in the last day`);
  return bits.join(' · ');
}

function WebhookForm({ existing: w, onDone }: { existing: Webhook | null; onDone: () => void }) {
  const [f, setF] = useState({
    name: w?.name ?? '', url: '', auth_mode: w?.auth_mode ?? 'bearer', secret: '', min_severity: w?.min_severity ?? 'attention',
    domains: (w?.domains ?? []).join(', '), send_resolved: Boolean(w?.send_resolved), enabled: Boolean(w?.enabled), start: 'now',
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // An empty address or secret keeps the saved one when editing.
    const body = {
      name: f.name.trim(), auth_mode: f.auth_mode, min_severity: f.min_severity, send_resolved: f.send_resolved,
      domains: f.domains.split(',').map((s) => s.trim()).filter(Boolean),
      ...((f.url.trim() || !w) && { url: f.url.trim() }),
      ...((f.secret || !w) && { secret: f.secret || null }),
      ...(w ? { enabled: f.enabled } : { start: f.start }),
    };
    try {
      await api(w ? `/webhooks/${w.id}` : '/webhooks', { method: w ? 'PUT' : 'POST', body: JSON.stringify(body) });
      notifications.show({ color: 'green', message: w ? 'Webhook saved' : 'Webhook added' });
      onDone();
    } catch (x) {
      setError({ message: (x as Error).message, field: (x as ApiError).data?.field });
      setBusy(false);
    }
  };
  return (
    <form noValidate onSubmit={submit}>
      <Stack>
        {!w && <Text size="sm" c="dimmed">The hub tells this address when something in the briefing appears, becomes more urgent or is resolved. It checks every few minutes and shortly after any change.</Text>}
        <TextInput label="Name" maxLength={60} autoComplete="off" value={f.name} onChange={(e) => set({ name: e.currentTarget.value })} error={err('name')} />
        <TextInput label="Address" autoComplete="off" spellCheck={false} value={f.url} onChange={(e) => set({ url: e.currentTarget.value })} error={err('url')}
          placeholder={w?.host ? `${w.host}/… (leave empty to keep the saved address)` : 'http://10.0.0.5:8440/v1/hook/personal-hub'}
          description="Private network addresses are fine. The address can hold a token, so it is never shown again after saving." />
        <Select label="Authentication" allowDeselect={false} data={AUTH} value={f.auth_mode} onChange={(v) => set({ auth_mode: v! })} error={err('auth_mode')} />
        <PasswordInput label="Secret" autoComplete="off" value={f.secret} onChange={(e) => set({ secret: e.currentTarget.value })} error={err('secret')}
          placeholder={w?.has_secret ? 'Saved. Type to replace it.' : ''} description="The bearer token, or the shared secret used to sign the body." />
        <Select label="Send" allowDeselect={false} data={SEVERITY} value={f.min_severity} onChange={(v) => set({ min_severity: v! })} error={err('min_severity')} />
        <TextInput label="Only these domains" placeholder="all domains" autoComplete="off" spellCheck={false} value={f.domains} onChange={(e) => set({ domains: e.currentTarget.value })} error={err('domains')}
          description="Comma separated, for example deadlines, flights. Empty means all." />
        <Checkbox label="Also send a message when an item is resolved" checked={f.send_resolved} onChange={(e) => set({ send_resolved: e.currentTarget.checked })} />
        {w
          ? <Checkbox label="On" checked={f.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
          : <Select label="First check" allowDeselect={false} data={START} value={f.start} onChange={(v) => set({ start: v! })} />}
        {error && !['name', 'url', 'auth_mode', 'secret', 'min_severity', 'domains'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
        <Actions><Button type="submit" loading={busy}>{w ? 'Save' : 'Add webhook'}</Button></Actions>
      </Stack>
    </form>
  );
}

export function SettingsWebhooks() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['webhooks'], queryFn: () => api<{ webhooks: Webhook[] }>('/webhooks') });
  // null: closed; 'new': adding; otherwise the webhook being edited or deleted.
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  const [busy, setBusy] = useState('');
  const reload = () => client.invalidateQueries({ queryKey: ['webhooks'] });

  const act = async (id: string, fn: () => Promise<string>) => {
    setBusy(id);
    try { notifications.show({ color: 'green', message: await fn() }); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
    await reload();
    setBusy('');
  };
  const test = (w: Webhook) => act(`test-${w.id}`, async () => {
    const r = await api<{ ok: boolean; error?: string; status?: number }>(`/webhooks/${w.id}/test`, { method: 'POST', body: '{}' });
    if (!r.ok) throw new Error(r.error || `The receiver answered ${r.status}`);
    return 'Test sent';
  });
  const check = (w: Webhook) => act(`run-${w.id}`, async () => {
    const r = await api<RunResult>(`/webhooks/${w.id}/run`, { method: 'POST', body: JSON.stringify({ retry_failed: true }) });
    if (r.checked.baseline) return `Recorded ${r.checked.baseline} items as the starting point`;
    const n = r.checked.new + r.checked.escalated + r.checked.resolved;
    return `${r.delivered.sent} sent, ${n} ${n === 1 ? 'change' : 'changes'} found`;
  });
  const remove = (w: Webhook) => {
    setDeleting(null);
    act(`delete-${w.id}`, async () => { await api(`/webhooks/${w.id}`, { method: 'DELETE', body: JSON.stringify({ confirm: true }) }); return 'Webhook deleted'; });
  };

  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the webhooks.'}</Alert>;
  const hooks = query.data.webhooks;
  return (
    <SectionCard h="auto" title="Webhooks" description={<>Push the briefing's changes to another system, such as the VorteX Axis inbox. Each message says what changed and carries no booking references, addresses or document numbers. Setting these up is for people at this dashboard only: agents cannot see or change them.</>}>
      <Stack>
      {!hooks.length && <Text size="sm">No webhooks yet.</Text>}
      {hooks.map((w) => (
        <Card key={w.id} withBorder>
          <Stack gap={4}>
            <Text><strong>{w.name}</strong> <Text span size="sm" c="dimmed">{w.host}</Text></Text>
            <Text size="sm" c={w.last_status === 'failing' && w.enabled ? 'red' : 'dimmed'}>{statusLine(w)}</Text>
            <Text size="sm" c="dimmed">{SEVERITY.find((s) => s.value === w.min_severity)?.label}{w.domains?.length ? `, only ${w.domains.join(', ')}` : ''}{w.send_resolved ? ', with resolved messages' : ''}. Added {when(w.created_at)}.</Text>
            <Group gap="xs" mt={4}>
              <Button size="xs" variant="default" loading={busy === `test-${w.id}`} onClick={() => test(w)}>Send test</Button>
              <Button size="xs" variant="default" loading={busy === `run-${w.id}`} onClick={() => check(w)}>Check now</Button>
              <Button size="xs" variant="default" onClick={() => setEditing(w)}>Edit</Button>
              <Button size="xs" variant="subtle" color="red" loading={busy === `delete-${w.id}`} onClick={() => setDeleting(w)}>Delete</Button>
            </Group>
          </Stack>
        </Card>
      ))}
      <Actions><Button onClick={() => setEditing('new')}>Add webhook</Button></Actions>
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing && editing !== 'new' ? `Edit ${editing.name}` : 'Add a webhook'}>
        {editing !== null && <WebhookForm existing={editing === 'new' ? null : editing} onDone={() => { setEditing(null); reload(); }} />}
      </Modal>
      <Modal opened={deleting !== null} onClose={() => setDeleting(null)} title={`Delete ${deleting?.name}?`}>
        <Stack>
          <Text size="sm">It stops sending, and its history here is removed. Messages already delivered stay where they arrived.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button color="red" onClick={() => deleting && remove(deleting)}>Delete</Button>
          </Group>
        </Stack>
      </Modal>
      </Stack>
    </SectionCard>
  );
}
