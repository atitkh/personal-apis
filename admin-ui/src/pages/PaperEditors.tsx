import { Button, Drawer, Group, Stack, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast } from '../components/records';

interface Pre { label: string; counts: { revisions: number; links: number; log: number } }
interface Core { title: string; co_authors: string[]; tags: string[]; projects: { slug: string }[] }

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

// Title, co-authors, tags and linked project slugs; only what changed is sent.
export function PaperCore({ slug, p }: { slug: string; p: Core }) {
  const client = useQueryClient();
  const [d, setD] = useState<Partial<Record<'title' | 'co' | 'tags' | 'projects', string>>>({});
  const [busy, setBusy] = useState(false);
  const cur = { title: p.title, co: p.co_authors.join(', '), tags: p.tags.join(', '), projects: p.projects.map((x) => x.slug).join(', ') };
  const v = { ...cur, ...d };
  const body: Record<string, unknown> = {};
  if (v.title.trim() !== cur.title) body.title = v.title.trim();
  if (v.co !== cur.co) body.co_authors = list(v.co);
  if (v.tags !== cur.tags) body.tags = list(v.tags);
  if (v.projects !== cur.projects) body.projects = list(v.projects);
  const dirty = Object.keys(body).length > 0;
  useDirtyGuard(dirty);
  const set = (k: keyof typeof cur) => (e: { currentTarget: { value: string } }) => { const x = e.currentTarget.value; setD((o) => ({ ...o, [k]: x })); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    setBusy(true);
    try {
      await api(`/papers/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast('Saved');
      setD({});
      await client.invalidateQueries({ queryKey: ['papers'] });
    } catch (err) { toast((err as Error).message, 'red'); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <Stack gap="xs">
        <TextInput label="Title" maxLength={160} value={v.title} onChange={set('title')} />
        <TextInput label="Co-authors" description="Comma separated" value={v.co} onChange={set('co')} />
        <TextInput label="Tags" description="Comma separated" value={v.tags} onChange={set('tags')} />
        <TextInput label="Linked projects" description="Project slugs, comma separated" value={v.projects} onChange={set('projects')} />
        <Group justify="flex-end" gap="xs">
          {dirty && <Button size="xs" variant="default" disabled={busy} onClick={() => setD({})}>Cancel</Button>}
          <Button size="xs" type="submit" loading={busy} disabled={!dirty}>Save</Button>
        </Group>
      </Stack>
    </form>
  );
}

// History drawer with compare + restore, and the delete preview.
export function PaperAdmin({ slug, current, history, onGone }: { slug: string; current: object; history: Revision[]; onGone: () => void }) {
  const client = useQueryClient();
  const base = `/papers/${encodeURIComponent(slug)}`;
  const [drawer, setDrawer] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const restore = (rev: number) => setAsk({
    title: `Restore revision ${rev}?`, body: 'The paper goes back to how it was then, as a new revision.', confirm: 'Restore',
    run: async () => {
      try {
        await api(`${base}/restore`, { method: 'POST', body: JSON.stringify({ rev }) });
        toast(`Revision ${rev} restored`);
        await client.invalidateQueries({ queryKey: ['papers'] });
      } catch (e) { toast((e as Error).message, 'red'); }
    },
  });
  const del = async () => {
    try {
      const pre = await api<Pre>(`${base}/delete-preview`);
      setDoomed({ path: base, title: `Delete ${pre.label}?`, after: onGone,
        goes: [`The paper record ${pre.label}`, `${pre.counts.log} log entries`, `${pre.counts.revisions} revisions`, `${pre.counts.links} links`],
        stays: ['The paper files in the repo (they are not deleted)', 'Projects and entities it points at'] });
    } catch (e) { toast((e as Error).message, 'red'); }
  };
  return (
    <>
      <Group gap="xs">
        <Button variant="default" onClick={() => setDrawer(true)}>History</Button>
        <Button variant="light" color="red" onClick={del}>Delete…</Button>
      </Group>
      <Drawer opened={drawer} onClose={() => setDrawer(false)} position="right" size="lg" title="Paper history">
        <HistoryCompare path={base} current={current} history={history} onRestore={restore} />
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="papers" onClose={() => setDoomed(null)} />
    </>
  );
}
