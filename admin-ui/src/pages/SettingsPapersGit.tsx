import { Alert, Badge, Button, Group, NumberInput, PasswordInput, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface GitSettings {
  remote_url: string; effective_remote: string | null; push: boolean; fetch_minutes: number;
  token: { source: 'stored' | 'env' | 'none'; can_store: boolean; updated_at: string | null };
}
interface RepoState { configured: boolean; repo_present: boolean; ahead: number; behind: number; needs_merge: boolean; push: string; last_fetch_at: string | null; last_error: string | null }
const SOURCE = { stored: ['Token saved', 'green'], env: ['From the environment', 'blue'], none: ['No token', 'gray'] } as const;
const REASON: Record<string, string> = {
  ok: 'OK',
  push_denied: 'The server refused the push. The token needs write access to this repository.',
  unauthorized: 'The server refused the token. Check that it is valid and has access to this repository.',
  rejected: 'Rejected: the remote has commits the hub does not have.',
  needs_merge: 'The remote and the hub copy have both changed. A person has to merge them.',
  unreachable: 'The server could not be reached. Check the address.',
  not_found: 'No repository was found at this address, or the token cannot see it.',
  timeout: 'The server took too long to answer.',
  not_configured: 'No repository is set up.',
  no_clone: 'Not checked: the hub has no copy of the repository yet.',
  detached: 'Not checked: the hub copy is not on a branch.',
  error: 'Git failed.',
};
const words = (code: string) => REASON[code] ?? code;

export function PapersGit() {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ['settings', 'papers-git'], queryFn: () => api<GitSettings>('/settings/papers-git') });
  const repo = useQuery({ queryKey: ['settings', 'papers-git', 'repo'], queryFn: () => api<RepoState>('/papers/repo') });
  const [url, setUrl] = useState<string | null>(null);
  const [push, setPush] = useState<boolean | null>(null);
  const [minutes, setMinutes] = useState<number | string | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [result, setResult] = useState<{ read: string; write: string } | null>(null);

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
    await client.invalidateQueries({ queryKey: ['settings'] });
    notifications.show({ color: 'green', message });
  };

  const s = settings.data;
  const [label, color] = SOURCE[s?.token.source ?? 'none'];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!s) return;
    run('save', async () => {
      const body = { remote_url: (url ?? s.remote_url).trim(), push: push ?? s.push, fetch_minutes: Number(minutes ?? s.fetch_minutes) || 0, ...(token.trim() ? { token: token.trim() } : {}) };
      await api('/settings/papers-git', { method: 'PUT', body: JSON.stringify(body) });
      setUrl(null); setPush(null); setMinutes(null); setToken('');
      await done('Git sync settings saved');
    });
  };
  const remove = () => {
    if (!window.confirm('Remove the saved Git access token?')) return;
    run('remove', async () => {
      await api('/settings/papers-git/token', { method: 'DELETE' });
      await done('Git access token removed');
    });
  };
  const test = () => run('test', async () => {
    setResult(await api<{ read: string; write: string }>('/settings/papers-git/test', { method: 'POST', body: '{}' }));
  });

  const r = repo.data;
  const problem = r && (r.needs_merge ? 'needs_merge' : !['ok', 'off', 'pending', 'idle'].includes(r.push) ? r.push : r.last_error);
  return (
    <SectionCard h="auto" title="Git sync" description="The Git repository the paper files are fetched from and pushed to. Changes apply without a restart."
      action={s && <Badge variant="light" color={color}>{label}</Badge>}>
      {settings.isLoading ? <Skeleton h={200} /> : !s ? <Alert color="red">{settings.error?.message}</Alert> : (
        <form onSubmit={submit} noValidate>
          <Stack>
            <TextInput label="Repository URL" placeholder="https://github.com/owner/repo.git" value={url ?? s.remote_url} onChange={(e) => setUrl(e.currentTarget.value)}
              error={error?.field === 'remote_url' ? error.message : undefined}
              description={`Leave empty for the default. In use now: ${s.effective_remote ?? 'none'}`} />
            <PasswordInput label="Git access token" autoComplete="new-password" value={token} disabled={!s.token.can_store}
              onChange={(e) => setToken(e.currentTarget.value)} error={error?.field === 'token' ? error.message : undefined}
              placeholder={s.token.source === 'stored' ? 'Enter a new token to replace the saved one' : ''}
              description={s.token.updated_at ? `Saved ${new Date(s.token.updated_at).toLocaleString()}. It is never shown again.` : 'It can be replaced or removed, never read back.'} />
            {!s.token.can_store && <Alert color="yellow">A token cannot be saved here because the server has no secret key. Set the secret key on the server, or give the token in PAPERS_GIT_TOKEN.</Alert>}
            {s.token.source === 'stored' && <Group><Button variant="subtle" color="red" loading={busy === 'remove'} onClick={remove}>Remove token</Button></Group>}
            <Switch label="Push the hub's commits to the repository" checked={push ?? s.push} onChange={(e) => setPush(e.currentTarget.checked)} />
            <NumberInput label="Fetch interval (minutes)" min={0} max={1440} allowDecimal={false} value={minutes ?? s.fetch_minutes} onChange={setMinutes}
              error={error?.field === 'papers_fetch_minutes' ? error.message : undefined} description="0 turns automatic fetching off." />
            {r && (
              <Text size="sm" c="dimmed">
                {!r.configured ? 'Not set up.' : !r.repo_present ? 'The hub has no copy yet.' : `${r.ahead} ahead, ${r.behind} behind.`}
                {r.last_fetch_at ? ` Last fetch ${new Date(r.last_fetch_at).toLocaleString()}.` : ''}
              </Text>
            )}
            {problem && <Alert color="yellow">{words(problem)}</Alert>}
            {result && (
              <Alert color={result.read === 'ok' && result.write === 'ok' ? 'green' : 'red'}>
                <Text size="sm">Read: {words(result.read)}</Text>
                <Text size="sm">Write: {words(result.write)}</Text>
              </Alert>
            )}
            {error && !['remote_url', 'token', 'papers_fetch_minutes'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
            <Actions>
              <Button variant="default" loading={busy === 'test'} onClick={test}>Test saved settings</Button>
              <Button type="submit" loading={busy === 'save'}>Save Git sync</Button>
            </Actions>
          </Stack>
        </form>
      )}
    </SectionCard>
  );
}
