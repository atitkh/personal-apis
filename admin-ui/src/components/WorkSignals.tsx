import { Alert, Badge, Button, Code, CopyButton, Group, Modal, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { DetailModal } from './DetailModal';
import { Ask, ConfirmModal, useAct, when } from './records';

interface SignalKey { id: number; agent: string; label: string; key_prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null }
interface Entry { kind: string; project: { slug: string; title: string } | null; folder: string | null; sub: boolean; at: number; ms: number | null; running: boolean }
interface Signals { at: number; agents: { agent: string; now: Entry | null; recent: Entry[] }[] }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const howLong = (ms: number) => {
  if (ms < 1000) return 'under a second';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
};
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// The token lives only in this component's state and is gone when it unmounts, like a new API key (pages/Keys.tsx).
function MakeToken({ agent, onClose }: { agent: string; onClose: () => void }) {
  const [label, setLabel] = useState('');
  const [made, setMade] = useState<{ label: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('signal-keys');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await act(async () => setMade(await api('/signal-keys', { method: 'POST', body: JSON.stringify({ agent, label: label.trim() }) })), 'Token made');
    setBusy(false);
  };
  const close = () => (made && !copied ? setAsk({ title: 'Close without copying the token?', body: 'It cannot be shown again. You would have to revoke it and make another.', confirm: 'Close anyway', danger: true, run: onClose }) : onClose());
  return (
    <Modal opened onClose={close} closeOnClickOutside={false} zIndex={300} title={made ? `Token made: ${made.label}` : 'Make a token'}>
      {made ? (
        <Stack>
          <Alert color="orange">Copy it now. The hub keeps only a fingerprint of it, so it is not shown again.</Alert>
          <TextInput readOnly aria-label="Signal token" value={made.token} onFocus={(e) => e.currentTarget.select()} styles={{ input: { fontFamily: 'monospace' } }} />
          <CopyButton value={made.token}>{({ copied: done, copy }) => <Button onClick={() => { copy(); setCopied(true); }}>{done ? 'Token copied' : 'Copy token'}</Button>}</CopyButton>
          <Text size="sm">It can only send work signals. It cannot read or change anything.</Text>
          <Group justify="flex-end"><Button variant="default" onClick={close}>Done</Button></Group>
        </Stack>
      ) : (
        <form onSubmit={submit}>
          <Stack>
            <TextInput label="Where it is used" placeholder="The machine, for example" maxLength={60} autoComplete="off" value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
            <Group justify="flex-end"><Button type="submit" loading={busy} disabled={!label.trim()}>Make token</Button></Group>
          </Stack>
        </form>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Modal>
  );
}

/** Work signals of one agent, by its name in the activity log: a key's name, or "oauth: <app>". */
export function WorkSignals({ agent }: { agent: string }) {
  const [making, setMaking] = useState(false);
  const [revokedToo, setRevokedToo] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useAct('signal-keys');
  const kq = useQuery({ queryKey: ['signal-keys', agent], queryFn: () => api<{ keys: SignalKey[] }>(`/signal-keys?agent=${encodeURIComponent(agent)}`) });
  const sq = useQuery({ queryKey: ['signals'], queryFn: () => api<Signals>('/signals'), refetchInterval: 5000 });
  const error = (kq.error || sq.error) as Error | null;
  const keys = kq.data?.keys ?? [];
  const live = keys.filter((k) => !k.revoked_at);
  const entries = sq.data?.agents.find((a) => a.agent === agent)?.recent ?? [];
  const revoke = (k: SignalKey) => setAsk({ title: `Revoke the token for ${k.label}?`, body: 'Signals sent with it are refused at once. The agent itself keeps working. This cannot be undone.', confirm: 'Revoke token', danger: true,
    run: () => act(() => api(`/signal-keys/${k.id}`, { method: 'DELETE' }), 'Token revoked') });
  return (
    <Stack>
      <Text size="sm">With a token, this agent's own tools tell the hub what kind of work they are doing (editing, testing, searching) and in which project folder. Commands, file names and contents are not sent, and the hub keeps the signals in memory for an hour.</Text>
      {error && <Alert color="red">{error.message}</Alert>}
      <Group justify="space-between">
        <Text fw={600}>Tokens</Text>
        <Button size="compact-sm" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setMaking(true)}>Make a token</Button>
      </Group>
      {!kq.data ? !kq.error && <Skeleton h={40} /> : (
        <Stack gap="xs">
          {!live.length && <Text size="sm" c="dimmed">No token yet, so this agent sends no signals.</Text>}
          {(revokedToo ? keys : live).map((k) => (
            <Group key={k.id} justify="space-between" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={500}>{k.label}</Text>
                <Text size="xs" c="dimmed"><Code>{k.key_prefix}…</Code> · {k.revoked_at ? `revoked ${when(k.revoked_at)}` : `last used ${k.last_used_at ? when(k.last_used_at) : 'never'}`}</Text>
              </div>
              {k.revoked_at ? <Badge color="red" variant="light">Revoked</Badge> : <Button size="compact-sm" color="red" variant="light" style={{ flex: 'none' }} aria-label={`Revoke the token for ${k.label}`} onClick={() => revoke(k)}>Revoke</Button>}
            </Group>
          ))}
          {live.length < keys.length && <Switch size="xs" label={`Show revoked (${keys.length - live.length})`} checked={revokedToo} onChange={(e) => setRevokedToo(e.currentTarget.checked)} />}
        </Stack>
      )}
      <Text fw={600}>Latest signals</Text>
      {!sq.data ? !sq.error && <Skeleton h={80} /> : !entries.length ? <Text size="sm" c="dimmed">Nothing in the last hour.</Text> : (
        <Stack gap={6}>
          {entries.map((e, i) => (
            <Group key={i} justify="space-between" wrap="nowrap" align="flex-start">
              <Text size="sm" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {cap(e.kind)}{e.project && <> · {e.project.title}{e.folder && <Text span c="dimmed"> / {e.folder}</Text>}</>}{e.sub && <Text span c="dimmed"> (subagent)</Text>}
              </Text>
              <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{e.running ? <Text span inherit c="teal" fw={600}>running now</Text> : e.ms === null ? 'length unknown' : howLong(e.ms)} · {clock(e.at)}</Text>
            </Group>
          ))}
        </Stack>
      )}
      {making && <MakeToken agent={agent} onClose={() => setMaking(false)} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}

export const WorkSignalsModal = ({ agent, name, onClose }: { agent: string; name: string; onClose: () => void }) => (
  <DetailModal title={`Work signals of ${name}`} onClose={onClose} size="min(640px, 94vw)"><WorkSignals agent={agent} /></DetailModal>
);
