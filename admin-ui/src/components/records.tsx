import { Badge, Button, Checkbox, Group, List, Modal, Paper, Stack, Switch, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { SideBySide } from '../pages/ConflictPanel';

// Parts shared by the record pages (Deadlines, Preferences): toasts, history and confirmations.
export interface Revision { rev: number; current?: boolean; source: string; actor?: string | null; note?: string | null; at: string }

export const toast = (message: string, color = 'teal') => notifications.show({ message, color });

// Run a change, refresh the page's lists, and say what happened. Resolves true when it worked.
export function useAct(key: string) {
  const client = useQueryClient();
  return async (what: () => Promise<unknown>, done?: string) => {
    try {
      await what();
      if (done) toast(done);
      await client.invalidateQueries({ queryKey: [key] });
      return true;
    } catch (e) {
      toast((e as Error).message, 'red');
      return false;
    }
  };
}

export const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const SOURCES: Record<string, string> = { create: 'Created', edit: 'Edited', restore: 'Restored', done: 'Marked done', end: 'Ended', unset: 'Removed', import: 'Filled from the entity notes' };

export function History({ history, onRestore, onCompare }: { history: Revision[]; onRestore: (rev: number) => void; onCompare?: (rev: number) => void }) {
  return (
    <Stack gap="xs">
      <Text fw={600}>History, {history.length} revision{history.length === 1 ? '' : 's'}</Text>
      <Text size="xs" c="dimmed">Every change is kept. Restoring adds a new revision, so nothing is lost.</Text>
      {history.map((r) => (
        <Paper key={r.rev} withBorder p="xs">
          <Group justify="space-between" wrap="nowrap">
            <div>
              <Group gap={6}><Text size="sm" fw={500}>Revision {r.rev}</Text>{r.current && <Badge size="xs" variant="light">Current</Badge>}</Group>
              <Text size="xs">{SOURCES[r.source] ?? r.source}{r.actor ? ` by ${r.actor}` : ''}{r.note ? `: ${r.note}` : ''}</Text>
              <Text size="xs" c="dimmed">{when(r.at)}</Text>
            </div>
            {!r.current && (
              <Group gap={4} wrap="nowrap">
                {onCompare && <Button size="compact-xs" variant="subtle" onClick={() => onCompare(r.rev)}>Compare</Button>}
                <Button size="compact-xs" variant="light" onClick={() => onRestore(r.rev)}>Restore</Button>
              </Group>
            )}
          </Group>
        </Paper>
      ))}
    </Stack>
  );
}

export interface Ask { title: string; body: string; confirm: string; danger?: boolean; run: () => unknown }

export function ConfirmModal({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  return (
    <Modal opened={!!ask} onClose={onClose} title={ask?.title} zIndex={400}>
      <Text size="sm">{ask?.body}</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button color={ask?.danger ? 'red' : undefined} onClick={() => { ask?.run(); onClose(); }}>{ask?.confirm}</Button>
      </Group>
    </Modal>
  );
}

export interface Doomed { path: string; title: string; goes: string[]; stays?: string[]; extra?: object; warn?: string; backup?: boolean; done?: (result: any) => string; after: () => void }

// Permanent delete: says what goes and offers a backup first. A failure stays in the dialog.
export function DeleteModal({ doomed, queryKey, onClose }: { doomed: Doomed | null; queryKey: string; onClose: () => void }) {
  const client = useQueryClient();
  const [chosen, setBackup] = useState<boolean | null>(null);
  const backup = chosen ?? !!doomed?.backup;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { setBackup(null); setError(''); onClose(); };
  const run = async () => {
    if (!doomed) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(doomed.path, { method: 'DELETE', body: JSON.stringify({ confirm: true, backup, ...doomed.extra }) });
      toast(doomed.done?.(result) ?? 'Deleted permanently');
      doomed.after();
      close();
      await client.invalidateQueries({ queryKey: [queryKey] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const items = (list: string[]) => <List size="sm">{list.map((t) => <List.Item key={t}>{t}</List.Item>)}</List>;
  return (
    <Modal opened={!!doomed} onClose={close} title={doomed?.title} zIndex={400}>
      <Stack gap="sm">
        <Text size="sm" fw={600}>This deletes</Text>
        {items(doomed?.goes ?? [])}
        {doomed?.stays && <><Text size="sm" fw={600}>This does not delete</Text>{items(doomed.stays)}</>}
        {doomed?.warn && <Text size="sm">{doomed.warn}</Text>}
        <Text size="sm" fw={600}>This cannot be undone.</Text>
        <Checkbox label="Back up the database first" description="Saves a copy named hub-pre-delete-<time>.db next to the daily backups."
          checked={backup} onChange={(e) => setBackup(e.currentTarget.checked)} />
        {error && <Text size="sm" c="red" role="alert">{error}</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>Cancel</Button>
          <Button color="red" loading={busy} onClick={run}>Delete permanently</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const PRE = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', verticalAlign: 'top' } as const;
const SKIP = new Set(['history', 'rev', 'current', 'updated_at', 'created_at', 'revisions', 'links', 'days_left', 'days_to_start', 'window', 'overdue']);
const show = (v: unknown) => (v == null || v === '' ? 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const label = (k: string) => { const t = k.replace(/_/g, ' '); return t[0].toUpperCase() + t.slice(1); };

// Multi-line or long strings get a line diff; short fields are shown whole.
const isLong = (v: unknown) => typeof v === 'string' && (v.includes('\n') || v.length > 120);

// History with a field diff (revision vs current) shown above the list, plus Restore.
export function HistoryCompare({ path, current, history, onRestore, only }: { path: string; current: object; history: Revision[]; onRestore: (rev: number) => void; only?: string[] }) {
  const [rev, setRev] = useState(0);
  const [whole, setWhole] = useState(false);
  const older = useQuery({ queryKey: ['history-compare', path, rev], queryFn: () => api<Record<string, unknown>>(`${path}?rev=${rev}`), enabled: rev > 0 });
  const now = current as Record<string, unknown>;
  const rows = older.data ? [...new Set([...Object.keys(older.data), ...Object.keys(now)])]
    .filter((k) => (!only || only.includes(k)) && !SKIP.has(k) && (typeof (older.data![k] ?? now[k]) !== 'object' || Array.isArray(older.data![k] ?? now[k])))
    .map((k) => ({ k, a: show(older.data![k]), b: show(now[k]), long: isLong(older.data![k]) || isLong(now[k]), old: String(older.data![k] ?? ''), cur: String(now[k] ?? '') }))
    .filter(({ a, b }) => a !== b) : [];
  return (
    <Stack gap="xs">
      {rev > 0 && (
        <Paper withBorder p="xs">
          <Group justify="space-between"><Text size="sm" fw={600}>Revision {rev} compared with current</Text><Button size="compact-xs" variant="subtle" onClick={() => setRev(0)}>Close</Button></Group>
          {older.error ? <Text size="sm" c="red">{(older.error as Error).message}</Text> : !older.data ? <Text size="sm" c="dimmed">Loading</Text> : !rows.length ? <Text size="sm" c="dimmed">No visible difference.</Text> : (
            <>{rows.some((r) => r.long) && <Switch size="xs" my={4} label="Show whole texts" checked={whole} onChange={(e) => setWhole(e.currentTarget.checked)} />}
            <Table><Table.Thead><Table.Tr><Table.Th>Field</Table.Th><Table.Th>Revision {rev}</Table.Th><Table.Th>Current</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{rows.map(({ k, a, b, long, old, cur }) => (
                <Table.Tr key={k}><Table.Td>{label(k)}</Table.Td>
                  {long && !whole
                    ? <Table.Td colSpan={2}><SideBySide a={`${old}\n`} b={`${cur}\n`} left={`Revision ${rev}`} right="Current" /></Table.Td>
                    : <><Table.Td style={PRE}>{a}</Table.Td><Table.Td style={PRE}>{b}</Table.Td></>}
                </Table.Tr>))}</Table.Tbody></Table></>
          )}
        </Paper>
      )}
      <History history={history} onCompare={setRev} onRestore={onRestore} />
    </Stack>
  );
}
