import { Button, Group, Stack, Tabs, TextInput, TagsInput } from '@mantine/core';
import { DetailModal } from '../components/DetailModal';
import { useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';
import { EntityPicker, ProjectsPicker, SuggestTags } from '../components/pickers';
import { PaperActivity } from './PaperActivity';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast } from '../components/records';

interface Pre { label: string; counts: { revisions: number; links: number; log: number } }
interface Core { title: string; aliases: string[]; co_authors: string[]; tags: string[]; projects: { slug: string }[] }

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

// Title, co-authors, tags and linked project slugs; only what changed is sent.
export function PaperCore({ slug, p }: { slug: string; p: Core }) {
  const client = useQueryClient();
  const [d, setD] = useState<Partial<{ title: string; aliases: string[]; co: string[]; tags: string[]; projects: string[] }>>({});
  const [busy, setBusy] = useState(false);
  const [relink, setRelink] = useState(false);
  const cur = { title: p.title, aliases: p.aliases, co: p.co_authors, tags: p.tags, projects: p.projects.map((x) => x.slug) };
  const v = { ...cur, ...d };
  const differs = (a: string[], b: string[]) => JSON.stringify(a) !== JSON.stringify(b);
  const body: Record<string, unknown> = {};
  if (v.title.trim() !== cur.title) body.title = v.title.trim();
  if (differs(v.aliases, cur.aliases)) body.aliases = v.aliases;
  if (relink || differs(v.co, cur.co)) body.co_authors = v.co;
  if (differs(v.tags, cur.tags)) body.tags = v.tags;
  if (differs(v.projects, cur.projects)) body.projects = v.projects;
  const dirty = Object.keys(body).length > 0;
  useDirtyGuard(dirty);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    setBusy(true);
    try {
      await api(`/papers/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast('Saved');
      setD({});
      setRelink(false);
      await client.invalidateQueries({ queryKey: ['papers'] });
    } catch (err) { toast((err as Error).message, 'red'); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <Stack gap="xs">
        <TextInput label="Title" maxLength={160} value={v.title} onChange={(e) => { const title = e.currentTarget.value; setD((o) => ({ ...o, title })); }} />
        <TagsInput label="Aliases" placeholder="Other names" maxTags={10} maxLength={60} value={v.aliases} onChange={(aliases) => setD((o) => ({ ...o, aliases }))} />
        <EntityPicker multi kinds={['person']} label="Co-authors" maxValues={30} value={v.co} onChange={(co) => setD((o) => ({ ...o, co }))} onCreated={() => setRelink(true)} />
        <SuggestTags field="paper_tags" label="Tags" value={v.tags} onChange={(tags) => setD((o) => ({ ...o, tags }))} />
        <ProjectsPicker label="Linked projects" value={v.projects} onChange={(projects) => setD((o) => ({ ...o, projects }))} />
        <Group justify="flex-end" gap="xs">
          {dirty && <Button size="xs" variant="default" disabled={busy} onClick={() => { setD({}); setRelink(false); }}>Cancel</Button>}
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
      {drawer && (
        <DetailModal title={"Paper activity"} onClose={() => setDrawer(false)} size="min(760px, 94vw)">
        <Tabs defaultValue="activity" keepMounted={false}>
          <Tabs.List mb="sm">
            <Tabs.Tab value="activity">Activity</Tabs.Tab>
            <Tabs.Tab value="versions">Record versions</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="activity"><PaperActivity slug={slug} /></Tabs.Panel>
          <Tabs.Panel value="versions"><HistoryCompare path={base} current={current} history={history} onRestore={restore} /></Tabs.Panel>
        </Tabs>
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="papers" onClose={() => setDoomed(null)} />
    </>
  );
}
