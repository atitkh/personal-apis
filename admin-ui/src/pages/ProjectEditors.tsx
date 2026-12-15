import { EntityPicker } from '../components/pickers';
import { DetailModal } from '../components/DetailModal';
import { ActionIcon, Alert, Button, Card, Group, List, Modal, NumberInput, Select, SimpleGrid, Stack, Switch, Text, TextInput, Textarea, Title, TypographyStylesProvider as Typography, TagsInput } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { guard, useDirtyGuard } from '../components/dirty';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast } from '../components/records';
import { Tabs } from '@mantine/core';
import { ProjectActivity } from './ProjectActivity';
import { useMachines } from '../shell/machines';

export interface Finding { label: string; field: string; excerpt: string }
type Save = (body: Record<string, unknown>) => Promise<boolean>;

// Long markdown field with a live preview. Raw HTML is never rendered (react-markdown default).
export function MarkdownEditor({ title, value, max, save }: { title: string; value: string | null; max: number; save: (v: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useDirtyGuard(draft !== null && draft !== (value ?? ''));
  const commit = async () => {
    if (draft === null) return;
    setSaving(true);
    if (await save(draft)) setDraft(null);
    setSaving(false);
  };
  const body = draft ?? value ?? '';
  const preview = <Typography><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{body || '*Nothing written yet*'}</ReactMarkdown></Typography>;
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Title order={5}>{title}</Title>
        {draft === null && <Button size="compact-sm" variant="subtle" onClick={() => setDraft(value ?? '')}>Edit</Button>}
      </Group>
      {draft === null ? preview : (
        <Stack gap="xs">
          <SimpleGrid cols={{ base: 1, md: 2 }}>
            <Textarea aria-label={`${title} markdown`} autosize minRows={8} maxRows={30} maxLength={max} autoFocus value={draft} onChange={(e) => setDraft(e.currentTarget.value)} description={`${draft.length} / ${max}`} />
            <div><Text size="xs" c="dimmed" mb={4}>Live preview</Text>{preview}</div>
          </SimpleGrid>
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={() => guard(() => setDraft(null), 'Leave without saving?')}>Cancel</Button>
            <Button size="xs" loading={saving} disabled={draft === (value ?? '')} onClick={commit}>Save</Button>
          </Group>
        </Stack>
      )}
    </Card>
  );
}

interface Col<T> { key: keyof T & string; label: string; number?: boolean; machine?: boolean; wide?: boolean }

// Row editor for one array field: edit rows, add, remove, save the whole array.
function RowEditor<T extends object>({ title, rows, cols, empty, field, save, required }: { title: string; rows: T[]; cols: Col<T>[]; empty: T; field: string; save: Save; required: (keyof T & string)[] }) {
  const [draft, setDraft] = useState<T[] | null>(null);
  const [saving, setSaving] = useState(false);
  const machines = useMachines(draft !== null && cols.some((c) => c.machine));
  const clean = (list: T[]) => list.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v != null)));
  const dirty = draft !== null && JSON.stringify(clean(draft)) !== JSON.stringify(clean(rows));
  useDirtyGuard(dirty);
  const names = [...new Set((machines.data?.machines ?? []).map((m) => m.name))];
  const bad = draft?.some((r) => required.some((k) => !String((r as Record<string, unknown>)[k] ?? '').trim()));
  const set = (i: number, k: string, v: unknown) => setDraft((d) => d && d.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const commit = async () => {
    if (!draft) return;
    setSaving(true);
    if (await save({ [field]: clean(draft) })) setDraft(null);
    setSaving(false);
  };
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Title order={5}>{title}</Title>
        {draft === null && <Button size="compact-sm" variant="subtle" onClick={() => setDraft(rows.map((r) => ({ ...r })))}>Edit {title.toLowerCase()}</Button>}
      </Group>
      {draft === null ? <Text size="sm" c="dimmed">{rows.length} saved. Edit to change them.</Text> : (
        <Stack gap="sm">
          {draft.map((r, i) => (
            <Group key={i} align="flex-end" wrap="nowrap" gap="xs">
              <SimpleGrid cols={{ base: 1, sm: 2 }} style={{ flex: 1, minWidth: 0 }} spacing="xs">
                {cols.map((c) => {
                  const v = (r as Record<string, unknown>)[c.key];
                  if (c.machine) return <Select key={c.key} label={c.label} searchable clearable data={[...new Set([...names, ...(v ? [String(v)] : [])])]} value={v ? String(v) : null} onChange={(x) => set(i, c.key, x ?? '')} />;
                  if (c.number) return <NumberInput key={c.key} label={c.label} min={1} max={65535} hideControls value={v == null || v === '' ? '' : Number(v)} onChange={(x) => set(i, c.key, x === '' ? '' : Number(x))} />;
                  return <TextInput key={c.key} label={c.label} value={String(v ?? '')} onChange={(e) => set(i, c.key, e.currentTarget.value)} style={c.wide ? { gridColumn: '1 / -1' } : undefined} />;
                })}
              </SimpleGrid>
              <ActionIcon color="red" variant="subtle" aria-label={`Remove row ${i + 1}`} onClick={() => setDraft(draft.filter((_, j) => j !== i))}><IconTrash size={16} /></ActionIcon>
            </Group>
          ))}
          <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} w="fit-content" onClick={() => setDraft([...draft, { ...empty }])}>Add row</Button>
          {bad && <Text size="xs" c="orange">Fill the required fields ({required.join(', ')}) in every row.</Text>}
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={() => guard(() => setDraft(null), 'Leave without saving?')}>Cancel</Button>
            <Button size="xs" loading={saving} disabled={!dirty || !!bad} onClick={commit}>Save</Button>
          </Group>
        </Stack>
      )}
    </Card>
  );
}

export interface Lists {
  repos: { url: string; role?: string | null }[];
  locations: { host: string; path: string; note?: string | null }[];
  deployments: { host?: string | null; url?: string | null; port?: number | null; container?: string | null; note?: string | null }[];
  commands: { label: string; command: string }[];
  collaborators?: string[] | null;
  aliases?: string[] | null;
}

function Collaborators({ stored, save }: { stored: string[]; save: Save }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [relink, setRelink] = useState(false);
  const [busy, setBusy] = useState(false);
  const value = draft ?? stored;
  const dirty = relink || JSON.stringify(value) !== JSON.stringify(stored);
  useDirtyGuard(dirty);
  const submit = async () => {
    setBusy(true);
    if ((await save({ collaborators: value })) !== false) { setDraft(null); setRelink(false); }
    setBusy(false);
  };
  return (
    <Stack gap="xs">
      <EntityPicker multi kinds={['person']} label="Collaborators" maxValues={20} value={value} onChange={setDraft} onCreated={() => setRelink(true)} />
      <Group justify="flex-end" gap="xs">
        {dirty && <Button size="xs" variant="default" disabled={busy} onClick={() => { setDraft(null); setRelink(false); }}>Cancel</Button>}
        <Button size="xs" loading={busy} disabled={!dirty} onClick={submit}>Save</Button>
      </Group>
    </Stack>
  );
}

function Aliases({ stored, save }: { stored: string[]; save: Save }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const value = draft ?? stored;
  const dirty = JSON.stringify(value) !== JSON.stringify(stored);
  useDirtyGuard(dirty);
  const submit = async () => {
    setBusy(true);
    if ((await save({ aliases: value })) !== false) setDraft(null);
    setBusy(false);
  };
  return (
    <Stack gap="xs">
      <TagsInput label="Aliases" placeholder="Other names" maxTags={10} maxLength={60} value={value} onChange={setDraft} />
      <Group justify="flex-end" gap="xs">
        {dirty && <Button size="xs" variant="default" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>}
        <Button size="xs" loading={busy} disabled={!dirty} onClick={submit}>Save</Button>
      </Group>
    </Stack>
  );
}

export function ListEditors({ p, save }: { p: Lists; save: Save }) {
  return (
    <Stack gap="md">
      <Aliases stored={p.aliases ?? []} save={save} />
      <Collaborators stored={p.collaborators ?? []} save={save} />
      <RowEditor title="Repos" field="repos" rows={p.repos} save={save} required={['url']} empty={{ url: '', role: '' }} cols={[{ key: 'url', label: 'URL', wide: true }, { key: 'role', label: 'Role' }]} />
      <RowEditor title="Locations" field="locations" rows={p.locations} save={save} required={['host', 'path']} empty={{ host: '', path: '', note: '' }} cols={[{ key: 'host', label: 'Machine', machine: true }, { key: 'path', label: 'Path' }, { key: 'note', label: 'Note', wide: true }]} />
      <RowEditor title="Deployments" field="deployments" rows={p.deployments} save={save} required={[]} empty={{ host: '', url: '', port: null, container: '', note: '' }} cols={[{ key: 'host', label: 'Machine', machine: true }, { key: 'url', label: 'URL' }, { key: 'port', label: 'Port', number: true }, { key: 'container', label: 'Container' }, { key: 'note', label: 'Note', wide: true }]} />
      <RowEditor title="Commands" field="commands" rows={p.commands} save={save} required={['label', 'command']} empty={{ label: '', command: '' }} cols={[{ key: 'label', label: 'Label' }, { key: 'command', label: 'Command', wide: true }]} />
    </Stack>
  );
}

// Publish switch: shows the public-text check first, and a clear confirm.
export function PublishControl({ base, published, onDone }: { base: string; published: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lint = useQuery({ queryKey: ['projects', 'lint', base, open], queryFn: () => api<{ findings: Finding[] }>(`${base}/lint`), enabled: open, gcTime: 0 });
  const findings = lint.data?.findings ?? [];
  const go = async () => {
    setBusy(true);
    try {
      await api(base, { method: 'PATCH', body: JSON.stringify({ published: published ? 0 : 1, ...(findings.length ? { confirm: true } : {}) }) });
      toast(published ? 'Unpublished' : 'Published');
      setOpen(false);
      onDone();
    } catch (e) { toast((e as Error).message, 'red'); } finally { setBusy(false); }
  };
  return (
    <>
      <Switch checked={published} onChange={() => setOpen(true)} label={published ? 'Published' : 'Private'} aria-label="Publish to the public site" />
      <Modal opened={open} onClose={() => setOpen(false)} title={published ? 'Unpublish this project?' : 'Publish this project?'}>
        <Stack gap="sm">
          <Text size="sm">{published ? 'It disappears from the public portfolio.' : 'The title, summary, public page, tech, categories and links become visible on the public site.'}</Text>
          {!published && (lint.isLoading ? <Text size="sm" c="dimmed">Checking the public text…</Text>
            : lint.error ? <Alert color="red">{(lint.error as Error).message}</Alert>
            : findings.length ? (
              <Alert color="orange" title="These look private">
                <List size="sm">{findings.map((f, i) => <List.Item key={i}>{f.label} in {f.field}: {f.excerpt}</List.Item>)}</List>
              </Alert>
            ) : <Alert color="green">The public text check found nothing private.</Alert>)}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
            <Button color={published ? 'red' : findings.length ? 'orange' : undefined} loading={busy} disabled={!published && !lint.data} onClick={go}>
              {published ? 'Unpublish' : findings.length ? 'Publish anyway' : 'Publish'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

interface Pre { label: string; published?: boolean; counts: { revisions: number; links: number } }

// History drawer with compare + restore, and the delete preview.
export function ProjectAdmin({ slug, current, history, onGone }: { slug: string; current: object; history: Revision[]; onGone: () => void }) {
  const client = useQueryClient();
  const base = `/projects/${encodeURIComponent(slug)}`;
  const [drawer, setDrawer] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const restore = (rev: number) => setAsk({
    title: `Restore revision ${rev}?`, body: 'The project goes back to how it was then, as a new revision. If the public text looks private, you are asked to confirm.', confirm: 'Restore',
    run: async () => {
      try {
        try { await api(`${base}/restore`, { method: 'POST', body: JSON.stringify({ rev }) }); }
        catch (e) {
          const d = (e as { data?: { code?: string; findings?: Finding[] } }).data;
          if (d?.code !== 'lint' || !window.confirm(`The public text gives away private details:\n${(d.findings ?? []).map((f) => `${f.label} in ${f.field}`).join('\n')}\nRestore anyway?`)) throw e;
          await api(`${base}/restore`, { method: 'POST', body: JSON.stringify({ rev, confirm: true }) });
        }
        toast(`Revision ${rev} restored`);
        await client.invalidateQueries({ queryKey: ['projects'] });
      } catch (e) { toast((e as Error).message, 'red'); }
    },
  });
  const del = async () => {
    try {
      const pre = await api<Pre>(`${base}/delete-preview`);
      setDoomed({ path: base, title: `Delete ${pre.label}?`, after: onGone,
        goes: [`The project ${pre.label}${pre.published ? ' (it is marked published)' : ''}`, `${pre.counts.revisions} revisions`, `${pre.counts.links} links`],
        stays: ['Repos, machines and papers it points at'] });
    } catch (e) { toast((e as Error).message, 'red'); }
  };
  return (
    <>
      <Group gap="xs">
        <Button variant="default" onClick={() => setDrawer(true)}>History</Button>
        <Button variant="light" color="red" onClick={del}>Delete…</Button>
      </Group>
      {drawer && (
        <DetailModal title={"Project history"} onClose={() => setDrawer(false)} size="min(760px, 94vw)">
        <Tabs defaultValue="activity" keepMounted={false}>
          <Tabs.List mb="sm">
            <Tabs.Tab value="activity">Activity</Tabs.Tab>
            <Tabs.Tab value="versions">Record versions</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="activity"><ProjectActivity slug={slug} /></Tabs.Panel>
          <Tabs.Panel value="versions"><HistoryCompare path={base} current={current} history={history} onRestore={restore} /></Tabs.Panel>
        </Tabs>
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="projects" onClose={() => setDoomed(null)} />
    </>
  );
}
