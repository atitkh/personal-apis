import { Badge, Button, Checkbox, Group, List, Modal, Paper, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';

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

export interface Doomed { path: string; title: string; goes: string[]; stays?: string[]; extra?: object; after: () => void }

// Permanent delete: says what goes and offers a backup first. A failure stays in the dialog.
export function DeleteModal({ doomed, queryKey, onClose }: { doomed: Doomed | null; queryKey: string; onClose: () => void }) {
  const client = useQueryClient();
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { setBackup(false); setError(''); onClose(); };
  const run = async () => {
    if (!doomed) return;
    setBusy(true);
    setError('');
    try {
      await api(doomed.path, { method: 'DELETE', body: JSON.stringify({ confirm: true, backup, ...doomed.extra }) });
      toast('Deleted permanently');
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
