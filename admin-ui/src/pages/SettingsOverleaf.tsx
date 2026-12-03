import { Alert, Badge, Button, Group, Modal, PasswordInput, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface TokenStatus { source: 'stored' | 'env' | 'none'; can_store: boolean; updated_at: string | null }
const SOURCE = { stored: ['Token saved', 'green'], env: ['From the environment', 'blue'], none: ['No token', 'gray'] } as const;

// The token is write-only: the server never sends it back, and the field is emptied once it is saved.
export function OverleafToken() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['settings', 'overleaf'], queryFn: () => api<TokenStatus>('/settings/overleaf') });
  const [token, setToken] = useState('');
  const [project, setProject] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  const run = async (what: 'save' | 'remove' | 'test', work: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    setResult(null);
    try {
      await work();
    } catch (e) {
      setError({ message: (e as Error).message, field: (e as ApiError).data?.field });
    } finally {
      setBusy(null);
    }
  };
  const done = async (message: string) => {
    await client.invalidateQueries({ queryKey: ['settings', 'overleaf'] });
    notifications.show({ color: 'green', message });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    run('save', async () => {
      await api('/settings/overleaf', { method: 'PUT', body: JSON.stringify({ token: token.trim() }) });
      setToken('');
      await done('Overleaf token saved');
    });
  };
  const remove = () => {
    setConfirming(false);
    run('remove', async () => {
      await api('/settings/overleaf', { method: 'DELETE' });
      await done('Overleaf token removed');
    });
  };
  const test = () => run('test', async () => {
    const r = await api<{ ok: boolean; reason?: string }>('/settings/overleaf/test', { method: 'POST', body: JSON.stringify({ project_id: project.trim() || undefined }) });
    setResult({ ok: r.ok, text: r.ok ? 'Overleaf accepted the token.' : r.reason || 'The test failed.' });
  });

  const s = status.data;
  const [label, color] = SOURCE[s?.source ?? 'none'];
  return (
    <SectionCard h="auto" title="Overleaf token" description="Used to pull linked papers from Overleaf. It can be replaced or removed, never read back."
      action={s && <Badge variant="light" color={color}>{label}</Badge>}>
      {status.isLoading ? <Skeleton h={120} /> : !s ? <Alert color="red">{status.error?.message}</Alert> : (
        <form onSubmit={submit} noValidate>
          <Stack>
            {!s.can_store && <Alert color="yellow">A token cannot be saved here because the server has no secret key to encrypt it with. Set the secret key on the server, or give the token in OVERLEAF_GIT_KEY.</Alert>}
            {s.source === 'env' && <Text size="sm" c="dimmed">The token now in use comes from OVERLEAF_GIT_KEY. A saved token takes its place.</Text>}
            {s.source === 'stored' && s.updated_at && <Text size="sm" c="dimmed">Saved {new Date(s.updated_at).toLocaleString()}</Text>}
            <PasswordInput label={s.source === 'stored' ? 'New token' : 'Token'} autoComplete="new-password" value={token} disabled={!s.can_store}
              onChange={(e) => setToken(e.currentTarget.value)} error={error?.field === 'token' ? error.message : undefined} />
            <TextInput label="Test against project (optional)" placeholder="Overleaf project URL or id" value={project}
              onChange={(e) => setProject(e.currentTarget.value)} error={error?.field === 'project_id' ? error.message : undefined} />
            {error && error.field !== 'token' && error.field !== 'project_id' && <Alert color="red">{error.message}</Alert>}
            {result && <Alert color={result.ok ? 'green' : 'red'}>{result.text}</Alert>}
            <Actions>
              {s.source === 'stored' && <Button variant="subtle" color="red" loading={busy === 'remove'} onClick={() => setConfirming(true)}>Remove</Button>}
              <Button variant="default" loading={busy === 'test'} onClick={test}>Test</Button>
              <Button type="submit" loading={busy === 'save'} disabled={!s.can_store || !token.trim()}>{s.source === 'stored' ? 'Replace token' : 'Save token'}</Button>
            </Actions>
          </Stack>
        </form>
      )}
      <Modal opened={confirming} onClose={() => setConfirming(false)} title="Remove the Overleaf token?">
        <Stack>
          <Text size="sm">The saved token is deleted. Pulls stop working unless the server has one in OVERLEAF_GIT_KEY.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button color="red" onClick={remove}>Remove token</Button>
          </Group>
        </Stack>
      </Modal>
    </SectionCard>
  );
}
