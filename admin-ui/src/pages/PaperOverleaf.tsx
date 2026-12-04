import { Alert, Badge, Button, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { Actions, SectionCard } from '../components/ui';
import { ConflictPanel } from './ConflictPanel';
import { PublishModal } from './PublishModal';
import { Fact } from './ProjectDetail';

// The paper record says approval|automatic; the link route takes approve|auto.
function whyNot(a: { state: string; reason: string | null }) {
  if (a.state === 'needs_approval') return a.reason === 'deletes' ? 'The change deletes files in Overleaf, which needs your approval' : 'The change is too large to publish unattended';
  if (a.state === 'conflicts') return 'There are open conflicts';
  if (a.state === 'rejected' || a.state === 'stale') return 'Overleaf rejected the push or changed in the meantime';
  return a.reason || 'It could not publish';
}

export interface OverleafLink { project_id?: string | null; push_mode?: 'approval' | 'automatic' | null }
type Mode = 'approve' | 'auto';
interface Conflict { branch: string; files: string[]; at: string; branches?: string[]; last_at?: string }
interface State {
  enabled: boolean;
  reason: string | null;
  status: string | null;
  last_pull_at: string | null;
  last_overleaf_commit: string | null;
  last_error: string | null;
  conflicts: Conflict[];
  published_pending?: boolean;
  published_at?: string | null;
  published_commit?: string | null;
  auto_paused?: boolean;
  last_auto?: { state: string; reason: string | null; at: string; attempts: number; stopped: boolean } | null;
  auto_paused_reason?: string | null;
  pull_minutes?: number;
  next_pull_at?: string | null;
}

const mins = (ms: number) => { const m = Math.round(ms / 60000); return m < 1 ? 'less than a minute' : `${m} min`; };
export function pullTiming(s: { last_pull_at: string | null; next_pull_at?: string | null; pull_minutes?: number }, now = Date.now()): string {
  const last = s.last_pull_at ? `Last pull ${mins(now - Date.parse(s.last_pull_at))} ago` : 'Never pulled';
  if (!s.pull_minutes) return `${last}, automatic pulls are off`;
  return s.next_pull_at ? `${last}, next in ${mins(Math.max(0, Date.parse(s.next_pull_at) - now))}` : last;
}
export interface Pulled { state: 'pulled' | 'up to date' | 'skipped' | 'blocked' | 'error'; reason?: string; error?: string; overleaf_commit?: string; merge?: string | null; changed_files?: number }
export function pullSentence(r: Pulled): string {
  if (r.error || r.reason) return r.error || r.reason || '';
  if (r.merge === 'conflicts') return 'Some files clash; see the conflicts on the paper page.';
  const n = r.changed_files ?? 0;
  return n ? `${n} ${n === 1 ? 'file' : 'files'} changed` : 'no changes';
}
const COLORS = { pulled: 'green', 'up to date': 'green', skipped: 'gray', blocked: 'yellow', error: 'red' };

export function PaperOverleaf({ slug, link }: { slug: string; link?: OverleafLink | null }) {
  const client = useQueryClient();
  const base = `/papers/${encodeURIComponent(slug)}/overleaf`;
  const state = useQuery({ queryKey: ['papers', 'overleaf', slug], queryFn: () => api<State>(base), refetchInterval: 30_000, refetchOnWindowFocus: true });
  const [idDraft, setId] = useState<string | null>(null);
  const [modeDraft, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pubOpen, setPubOpen] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const saved = link?.project_id ?? '';
  const id = idDraft ?? saved;
  const mode: Mode = modeDraft ?? (link?.push_mode === 'automatic' ? 'auto' : 'approve');
  const dirty = idDraft !== null || modeDraft !== null;

  const run = async (what: string, failed: string, work: () => Promise<void>) => {
    setBusy(what);
    setTest(null);
    try {
      await work();
    } catch (e) {
      notifications.show({ color: 'red', title: failed, message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const refresh = () => client.invalidateQueries({ queryKey: ['papers'] });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run('save', 'Could not save', async () => {
      await api(base, { method: 'PUT', body: JSON.stringify({ project_id: id.trim() || null, push_mode: mode }) });
      await refresh();
      setId(null);
      setMode(null);
      notifications.show({ color: 'green', message: id.trim() ? 'Overleaf link saved' : 'Overleaf link cleared' });
    });
  };
  const check = () => run('test', 'Could not test', async () => {
    const r = await api<{ ok: boolean; reason?: string }>(`${base}/test`, { method: 'POST', body: '{}' });
    setTest({ ok: r.ok, text: r.ok ? 'The project can be read.' : r.reason || 'The test failed.' });
  });
  const pull = () => run('pull', 'Could not pull', async () => {
    const r = await api<Pulled>(`${base}/pull`, { method: 'POST', body: '{}' });
    await refresh();
    const clash = r.merge === 'conflicts';
    notifications.show({
      color: clash ? 'yellow' : COLORS[r.state],
      title: `Pull: ${r.state}`,
      message: pullSentence(r),
    });
  });
  const dismiss = (branch: string) => run(branch, 'Could not dismiss', async () => {
    await api(`${base}/dismiss`, { method: 'POST', body: JSON.stringify({ branch }) });
    await refresh();
  });

  const s = state.data;
  return (
    <SectionCard h="auto" title="Overleaf" description="Link an Overleaf project and pull its changes into the paper.">
      <Stack>
        <form onSubmit={submit} noValidate>
          <Stack>
            <TextInput label="Project URL or id" placeholder="https://www.overleaf.com/project/…" value={id}
              onChange={(e) => setId(e.currentTarget.value)} description="Leave empty and save to remove the link." />
            <Select label="Push mode" allowDeselect={false} value={mode} onChange={(v) => v && setMode(v as Mode)}
              description="Automatic: hub edits to paper/ are published after the quiet time set in Settings, Papers (0 there turns it off). It waits for you on deletes, more than 10 files or 500 changed lines, conflicts, paused pulls, or when Overleaf rejects or changed; errors are tried 3 times."
              data={[{ value: 'approve', label: 'Ask for approval' }, { value: 'auto', label: 'Automatic' }]} />
            {test && <Alert color={test.ok ? 'green' : 'red'}>{test.text}</Alert>}
            <Actions>
              <Button variant="default" loading={busy === 'test'} disabled={!saved || dirty || !!busy} onClick={check}>Test</Button>
              <Button variant="default" loading={busy === 'pull'} disabled={!saved || dirty || !!busy} onClick={pull}>Pull now</Button>
              <Button variant="default" disabled={!saved || dirty || !!busy || !!s?.conflicts.length} onClick={() => setPubOpen(true)}>Publish to Overleaf</Button>
              <Button type="submit" loading={busy === 'save'} disabled={!dirty || !!busy}>Save</Button>
            </Actions>
          </Stack>
        </form>
        {state.error && <Alert color="red">{state.error.message}</Alert>}
        {s && (
          <Stack gap="xs">
            {saved && !s.enabled && <Alert color="yellow">Pulling is not enabled for this link ({s.reason}). Save the link again to enable it.</Alert>}
            <Text size="sm" c="dimmed">{pullTiming(s)}</Text>
            {s.auto_paused && (
              <Alert color="orange" title="Automatic pulls paused">
                {s.auto_paused_reason}
                <Actions><Button variant="default" loading={busy === 'resume'} disabled={!!busy} onClick={() => run('resume', 'Could not resume', async () => { await api(`${base}/resume`, { method: 'POST', body: '{}' }); await refresh(); })}>Resume</Button></Actions>
              </Alert>
            )}
            {link?.push_mode === 'automatic' && s.last_auto && !['published', 'nothing', 'not_automatic'].includes(s.last_auto.state) && (
              <Alert color="orange" title={s.last_auto.stopped ? 'Auto publish stopped' : `Auto publish will retry (attempt ${s.last_auto.attempts} of 3 failed)`}>
                {whyNot(s.last_auto)} ({new Date(s.last_auto.at).toLocaleString()}){s.last_auto.stopped ? '. It waits until the paper changes, you resume, or you publish.' : ''}
                <Actions>
                  <Button variant="default" loading={busy === 'resume'} disabled={!!busy} onClick={() => run('resume', 'Could not resume', async () => { await api(`${base}/resume`, { method: 'POST', body: '{}' }); await refresh(); })}>Resume</Button>
                  <Button variant="default" disabled={dirty || !!busy || !!s.conflicts.length} onClick={() => setPubOpen(true)}>Publish to Overleaf</Button>
                </Actions>
              </Alert>
            )}
            <Fact label="Last pull"><Text size="sm">{s.last_pull_at ? `${new Date(s.last_pull_at).toLocaleString()}${s.status ? ` · ${s.status}` : ''}` : 'Never'}</Text></Fact>
            <Fact label="Overleaf commit"><Text size="sm">{s.last_overleaf_commit?.slice(0, 8) || 'None'}</Text></Fact>
            {s.last_error && <Alert color="red" title="Last error">{s.last_error}</Alert>}
            {s.published_pending && <Badge color="blue" variant="light" w="fit-content">Hub changes not yet published</Badge>}
            {s.published_at && <Text size="sm" c="dimmed">Last published {mins(Date.now() - Date.parse(s.published_at))} ago{s.published_commit ? ` (${s.published_commit.slice(0, 8)})` : ''}</Text>}
            {s.conflicts.map((c) => (
              <ConflictPanel key={c.branch} base={base} branch={c.branch} at={c.at} versions={c.branches?.length ?? 1} busy={busy} onResolved={refresh} onDiscard={() => dismiss(c.branch)} />
            ))}
          </Stack>
        )}
      </Stack>
    <PublishModal base={base} opened={pubOpen} onClose={() => setPubOpen(false)} onPublished={refresh} />
    </SectionCard>
  );
}
