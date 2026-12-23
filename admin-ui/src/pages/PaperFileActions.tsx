import { Alert, Badge, Button, Code, Group, Modal, SegmentedControl, Skeleton, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { guard, useDirtyGuard } from '../components/dirty';
import { ago } from './SettingsBackups';

// Create, edit, rename, delete and restore single files under paper/ and context/. Each change is one commit.

export const writable = (p: string) => /^(paper|context)\/./.test(p) && !/[*?[\]]/.test(p) && !/(^|\/)claude\.md$/i.test(p);

interface Read { content: string | null; sha256: string; truncated?: boolean; note?: string }
interface History { commits: { commit: string; author: string; at: string; subject: string }[] }

const baseOf = (slug: string) => `/papers/${encodeURIComponent(slug)}`;
const send = (url: string, method: string, body: object) => api(url, { method, body: JSON.stringify(body) });
const failed = (title: string, e: unknown) => notifications.show({ color: 'red', title, message: (e as Error).message });
const done = (message: string) => notifications.show({ color: 'green', message });
// A textarea only holds \n, so CRLF files are put back as they were on save.
const lf = (s: string) => s.replace(/\r\n/g, '\n');

async function readForEdit(slug: string, path: string) {
  const r = await api<Read>(`${baseOf(slug)}/file?path=${encodeURIComponent(path)}&max_bytes=524288`);
  if (r.content == null) throw new Error(r.note || 'This is not a text file.');
  // saving a cut or wrongly decoded text would lose part of the file
  if (r.truncated) throw new Error('The file is too large to edit here.');
  if (r.content.includes('�')) throw new Error('The file is not valid UTF-8, so it cannot be edited here.');
  return { content: lf(r.content), sha256: r.sha256, crlf: r.content.includes('\r\n') };
}
type Version = Awaited<ReturnType<typeof readForEdit>>;

function Editor({ slug, path, start, onClose }: { slug: string; path: string; start: Version; onClose: () => void }) {
  const client = useQueryClient();
  const [from, setFrom] = useState(start);
  const [text, setText] = useState(start.content);
  const [theirs, setTheirs] = useState<Version | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = text !== from.content;
  useDirtyGuard(dirty);

  const save = async (sha256: string) => {
    setBusy(true);
    try {
      await send(`${baseOf(slug)}/file`, 'PUT', { path, content: from.crlf ? text.replace(/\n/g, '\r\n') : text, expected_sha256: sha256 });
      done(`Saved ${path}`);
      client.invalidateQueries({ queryKey: ['papers'] });
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.data.code === 'file_changed') {
        try { setTheirs(await readForEdit(slug, path)); } catch (err) { failed('The file changed and could not be read', err); }
      } else failed('Could not save', e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={() => guard(onClose)} title={`Edit ${path}`} size="xl" closeOnClickOutside={false}>
      <Stack gap="sm">
        {theirs && (
          <Alert color="yellow" title="The file changed since you opened it">
            <Stack gap="xs">
              <Text size="sm">This is the current version. Keep mine saves your text over it; Use theirs drops your text.</Text>
              <div style={{ maxHeight: 220, overflowY: 'auto', minWidth: 0 }}><Code block style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{theirs.content}</Code></div>
              <Group gap="xs">
                <Button size="xs" color="red" loading={busy} onClick={() => save(theirs.sha256)}>Keep mine</Button>
                <Button size="xs" variant="default" disabled={busy} onClick={() => { setFrom(theirs); setText(theirs.content); setTheirs(null); }}>Use theirs</Button>
                <Button size="xs" variant="subtle" disabled={busy} onClick={() => setTheirs(null)}>Cancel</Button>
              </Group>
            </Stack>
          </Alert>
        )}
        <Textarea aria-label={`Contents of ${path}`} autosize minRows={12} maxRows={24} value={text} spellCheck={false} disabled={busy}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 13 } }} onChange={(e) => setText(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={() => guard(onClose)}>Close</Button>
          <Button loading={busy} disabled={!dirty || !!theirs} onClick={() => save(from.sha256)}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function HistoryModal({ slug, path, onClose }: { slug: string; path: string; onClose: () => void }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const h = useQuery({ queryKey: ['papers', 'commits', slug, path], queryFn: () => api<History>(`${baseOf(slug)}/commits?path=${encodeURIComponent(path)}`) });
  const restore = async (commit: string) => {
    if (!window.confirm(`Restore ${path} as it was in ${commit}? This is saved as a new commit.`)) return;
    setBusy(commit);
    try {
      const out = await send(`${baseOf(slug)}/file/restore`, 'POST', { path, commit }) as { status: string };
      done(out.status === 'unchanged' ? 'The file already matches that version' : `Restored ${path}`);
      client.invalidateQueries({ queryKey: ['papers'] });
      onClose();
    } catch (e) {
      failed('Could not restore', e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`History of ${path}`} size="lg">
      {h.isLoading ? <Skeleton h={120} /> : !h.data ? <Alert color="yellow">Could not list the history: {h.error?.message}</Alert>
        : !h.data.commits.length ? <Text size="sm" c="dimmed">No commits touched this file.</Text> : (
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Newest first. To bring back a deleted file, restore the version before the delete.</Text>
            {h.data.commits.map((c) => (
              <Group key={c.commit} justify="space-between" wrap="nowrap">
                <div style={{ minWidth: 0 }}>
                  <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{c.subject}</Text>
                  <Text size="xs" c="dimmed">{c.commit} · {c.author} · {ago(c.at)}</Text>
                </div>
                <Button size="compact-sm" variant="default" loading={busy === c.commit} disabled={!!busy} onClick={() => restore(c.commit)}>Restore</Button>
              </Group>
            ))}
          </Stack>
        )}
    </Modal>
  );
}

export function FileActions({ slug, path, binary, deleted, auto, onMoved }: { slug: string; path: string; binary: boolean; deleted?: boolean; auto?: boolean; onMoved?: (to: string) => void }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState<Version | null>(null);
  const [modal, setModal] = useState<'rename' | 'delete' | 'history' | null>(null);
  const [to, setTo] = useState(path);
  const [busy, setBusy] = useState(false);
  if (!writable(path)) return <Badge variant="light" color="gray">Read only</Badge>;

  const run = async (title: string, work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (e) { failed(title, e); } finally { setBusy(false); }
  };
  const edit = () => run('Cannot edit this file', async () => setEditing(await readForEdit(slug, path)));
  const rename = (e: FormEvent) => {
    e.preventDefault();
    run('Could not rename', async () => {
      await send(`${baseOf(slug)}/file/move`, 'POST', { path, to: to.trim() });
      done(`Renamed to ${to.trim()}`);
      setModal(null);
      onMoved?.(to.trim());
      await client.invalidateQueries({ queryKey: ['papers'] });
    });
  };
  const remove = () => run('Could not delete', async () => {
    await send(`${baseOf(slug)}/file`, 'DELETE', { path });
    done(`Deleted ${path}`);
    setModal(null);
    await client.invalidateQueries({ queryKey: ['papers'] });
  });

  return (
    <Group gap="xs">
      {!deleted && !binary && <Button size="compact-sm" variant="default" loading={busy && !modal} onClick={edit}>Edit</Button>}
      {!deleted && <Button size="compact-sm" variant="default" onClick={() => { setTo(path); setModal('rename'); }}>Rename</Button>}
      {!deleted && <Button size="compact-sm" variant="default" color="red" onClick={() => setModal('delete')}>Delete</Button>}
      <Button size="compact-sm" variant="default" onClick={() => setModal('history')}>History</Button>
      {editing && <Editor slug={slug} path={path} start={editing} onClose={() => setEditing(null)} />}
      <Modal opened={modal === 'rename'} onClose={() => setModal(null)} title={`Rename ${path}`}>
        <form onSubmit={rename}>
          <Stack gap="sm">
            <TextInput label="New path" description="Starts with paper/ or context/" value={to} onChange={(e) => setTo(e.currentTarget.value)} data-autofocus />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setModal(null)}>Cancel</Button>
              <Button type="submit" loading={busy} disabled={to.trim() === path || !writable(to.trim())}>Rename</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
      <Modal opened={modal === 'delete'} onClose={() => setModal(null)} title={`Delete ${path}?`}>
        <Stack gap="sm">
          <Text size="sm">You can bring it back from its history.</Text>
          {auto && path.startsWith('paper/') && <Text size="sm">This paper publishes automatically, but a delete waits for your approval at publish.</Text>}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setModal(null)}>Cancel</Button>
            <Button color="red" loading={busy} onClick={remove}>Delete</Button>
          </Group>
        </Stack>
      </Modal>
      {modal === 'history' && <HistoryModal slug={slug} path={path} onClose={() => setModal(null)} />}
    </Group>
  );
}

export function NewFile({ slug, onCreated }: { slug: string; onCreated: (path: string) => void }) {
  const client = useQueryClient();
  const [opened, setOpened] = useState(false);
  const [folder, setFolder] = useState('paper');
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  useDirtyGuard(opened && !!(name || content));
  const path = `${folder}/${name.trim()}`;
  const close = () => { setOpened(false); setName(''); setContent(''); };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await send(`${baseOf(slug)}/file`, 'POST', { path, content });
      done(`Created ${path}`);
      close();
      onCreated(path);
      await client.invalidateQueries({ queryKey: ['papers'] });
    } catch (err) {
      failed('Could not create the file', err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="xs" variant="default" onClick={() => setOpened(true)}>New file</Button>
      <Modal opened={opened} onClose={() => guard(close)} title="New file" size="lg" closeOnClickOutside={false}>
        <form onSubmit={create}>
          <Stack gap="sm">
            <SegmentedControl value={folder} onChange={setFolder} data={['paper', 'context'].map((v) => ({ value: v, label: `${v}/` }))} />
            <TextInput label="Name" placeholder="notes.md or sections/method.tex" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
            <Textarea label="Content (optional)" autosize minRows={6} maxRows={18} spellCheck={false} value={content} onChange={(e) => setContent(e.currentTarget.value)} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => guard(close)}>Cancel</Button>
              <Button type="submit" loading={busy} disabled={!name.trim() || name.trim().endsWith('/') || !writable(path)}>Create</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </>
  );
}
