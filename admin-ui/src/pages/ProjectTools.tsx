import { ActionIcon, Alert, Anchor, Badge, Button, Card, Group, Menu, Modal, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowDown, IconArrowUp, IconDots, IconGitBranch, IconPencil, IconRefresh, IconTags, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { SectionCard } from '../components/ui';

const post = (path: string, body: unknown = {}, method = 'POST') => api(path, { method, body: JSON.stringify(body) });
const fail = (e: Error) => notifications.show({ color: 'red', message: e.message });
const ago = (t?: string | null) => {
  if (!t) return '';
  const d = Math.max(0, Date.now() - Date.parse(t));
  const days = Math.floor(d / 86400000);
  if (days >= 1) return days === 1 ? 'yesterday' : `${days} days ago`;
  const h = Math.floor(d / 3600000);
  if (h >= 1) return `${h} h ago`;
  const m = Math.floor(d / 60000);
  return m >= 1 ? `${m} min ago` : 'just now';
};

/* ---------- Categories manager ---------- */

interface Cat { id: number; name: string; projects: number; published: number; highlights: number }

export function CategoriesModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['projects', 'categories'], enabled: opened, queryFn: () => api<{ categories: Cat[] }>('/projects/categories') });
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  const cats = q.data?.categories ?? [];
  const done = () => client.invalidateQueries({ queryKey: ['projects'] }).then(() => client.invalidateQueries({ queryKey: ['portfolio'] }));
  const run = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSuccess: () => { setEditing(null); setConfirmDel(null); return done(); },
    onError: fail,
  });
  const move = (i: number, d: number) => {
    const order = cats.map((c) => c.id);
    [order[i], order[i + d]] = [order[i + d], order[i]];
    run.mutate(() => post('/projects/categories/reorder', { order }));
  };
  const add = () => { const v = name.trim(); if (v) run.mutate(() => post('/projects/categories', { name: v }).then(() => setName(''))); };
  return (
    <Modal opened={opened} onClose={onClose} title="Manage categories" size="lg">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">One list for projects and the public portfolio. A category in use cannot be deleted.</Text>
        {q.isLoading ? <Skeleton h={120} /> : q.isError ? <Alert color="red">{(q.error as Error).message}</Alert> : (
          <Stack gap={6}>
            {cats.map((c, i) => (
              <Card key={c.id} padding="xs" withBorder>
                {editing?.id === c.id ? (
                  <Group gap="xs">
                    <TextInput aria-label="New name" style={{ flex: 1 }} maxLength={40} value={editing.name} onChange={(e) => setEditing({ id: c.id, name: e.currentTarget.value })} />
                    <Button size="compact-sm" loading={run.isPending} onClick={() => run.mutate(() => post(`/projects/categories/${c.id}`, { name: editing.name.trim() }, 'PATCH'))}>Save</Button>
                    <Button size="compact-sm" variant="subtle" onClick={() => setEditing(null)}>Cancel</Button>
                  </Group>
                ) : (
                  <Group gap="xs" justify="space-between" wrap="nowrap">
                    <div>
                      <Text size="sm" fw={600}>{c.name}</Text>
                      <Text size="xs" c="dimmed">{c.projects} project{c.projects === 1 ? '' : 's'}, {c.published} published, {c.highlights} highlight{c.highlights === 1 ? '' : 's'}</Text>
                    </div>
                    <Group gap={2} wrap="nowrap">
                      <ActionIcon variant="subtle" aria-label={`Move ${c.name} up`} disabled={i === 0} onClick={() => move(i, -1)}><IconArrowUp size={16} /></ActionIcon>
                      <ActionIcon variant="subtle" aria-label={`Move ${c.name} down`} disabled={i === cats.length - 1} onClick={() => move(i, 1)}><IconArrowDown size={16} /></ActionIcon>
                      <ActionIcon variant="subtle" aria-label={`Rename ${c.name}`} onClick={() => setEditing({ id: c.id, name: c.name })}><IconPencil size={16} /></ActionIcon>
                      {confirmDel === c.id ? (
                        <Button size="compact-sm" color="red" loading={run.isPending} onClick={() => run.mutate(() => post(`/projects/categories/${c.id}`, {}, 'DELETE'))}>Confirm delete</Button>
                      ) : (
                        <ActionIcon variant="subtle" color="red" aria-label={`Delete ${c.name}`} disabled={c.projects > 0}
                          title={c.projects > 0 ? `${c.projects} project(s) use it` : 'Delete'} onClick={() => setConfirmDel(c.id)}><IconTrash size={16} /></ActionIcon>
                      )}
                    </Group>
                  </Group>
                )}
              </Card>
            ))}
            {!cats.length && <Text size="sm" c="dimmed">No categories yet.</Text>}
          </Stack>
        )}
        <Group gap="xs">
          <TextInput aria-label="New category" placeholder="New category" style={{ flex: 1 }} maxLength={40} value={name} onChange={(e) => setName(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
          <Button onClick={add} disabled={!name.trim()} loading={run.isPending}>Add</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/* ---------- Repo finder ---------- */

interface Suggestion { slug: string; title: string }
interface Repo { full_name: string; owner: string; name: string; url?: string; description?: string; archived?: boolean; updated_at?: string; suggestions: Suggestion[] }
interface Finder { configured: boolean; ok?: boolean; error?: string; total?: number; unlinked?: number; repos?: Repo[] }

export function RepoFinderModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['projects', 'suggest-repos'], enabled: opened, staleTime: 0, queryFn: () => post('/projects/suggest-repos') as Promise<Finder> });
  const [gone, setGone] = useState<string[]>([]);
  const refreshBoard = () => client.invalidateQueries({ queryKey: ['projects', 'list'] });
  const link = useMutation({
    mutationFn: async ({ r, s }: { r: Repo; s: Suggestion }) => {
      const cur = await api<{ repos: Record<string, unknown>[] }>(`/projects/${encodeURIComponent(s.slug)}`);
      const repos = (cur.repos ?? []).map(({ url, host, owner, name, role }) => ({ url, host, owner, name, role }));
      repos.push({ url: r.url || `${r.owner}/${r.name}`, host: 'gitea', owner: r.owner, name: r.name, role: undefined });
      await post(`/projects/${encodeURIComponent(s.slug)}`, { repos }, 'PATCH');
      return r;
    },
    onSuccess: (r, v) => { setGone((g) => [...g, r.full_name]); notifications.show({ color: 'green', message: `${r.full_name} linked to ${v.s.title}` }); refreshBoard(); },
    onError: fail,
  });
  const add = useMutation({
    mutationFn: async (r: Repo) => {
      const created = await post('/projects', { title: r.name, status: 'idea' }) as { slug: string };
      await post(`/projects/${encodeURIComponent(created.slug)}`, { repos: [{ url: r.url || `${r.owner}/${r.name}`, host: 'gitea', owner: r.owner, name: r.name }] }, 'PATCH');
      return r;
    },
    onSuccess: (r) => { setGone((g) => [...g, r.full_name]); notifications.show({ color: 'green', message: `${r.full_name} added as a project` }); refreshBoard(); },
    onError: fail,
  });
  const d = q.data;
  const repos = (d?.repos ?? []).filter((r) => !gone.includes(r.full_name));
  return (
    <Modal opened={opened} onClose={onClose} title="Find Gitea repos" size="xl">
      <Stack gap="sm">
        {q.isLoading ? <Skeleton h={160} /> : q.isError ? <Alert color="red">{(q.error as Error).message}</Alert>
          : !d?.configured ? <Alert color="yellow">The hub has no Gitea token (GITEA_ACCESS_TOKEN), so it cannot read repos.</Alert>
          : !d.ok ? <Alert color="red">Gitea could not be read{d.error ? `: ${d.error}` : ''}.</Alert>
          : (
            <>
              <Text size="sm" c="dimmed">{d.unlinked} of {d.total} repos are not listed by any project. A proposal is only a guess from the names.</Text>
              {!repos.length && <Text size="sm">Nothing left to add.</Text>}
              {repos.map((r) => (
                <Card key={r.full_name} padding="sm" withBorder>
                  <Stack gap={6}>
                    <Group gap="xs"><Text fw={600} size="sm">{r.full_name}</Text>{r.archived && <Badge size="xs" color="gray">Archived</Badge>}
                      {r.updated_at && <Text size="xs" c="dimmed">updated {ago(r.updated_at)}</Text>}</Group>
                    {r.description && <Text size="sm" c="dimmed">{r.description}</Text>}
                    <Group gap="xs">
                      <Button size="compact-sm" loading={add.isPending && add.variables?.full_name === r.full_name} onClick={() => add.mutate(r)}>Add as project</Button>
                      {r.suggestions.map((s) => (
                        <Button key={s.slug} size="compact-sm" variant="light" loading={link.isPending && link.variables?.r.full_name === r.full_name} onClick={() => link.mutate({ r, s })}>Link to {s.title}</Button>
                      ))}
                    </Group>
                  </Stack>
                </Card>
              ))}
            </>
          )}
      </Stack>
    </Modal>
  );
}

/* ---------- Board More menu ---------- */

export function BoardMenu() {
  const client = useQueryClient();
  const [open, setOpen] = useState<'cats' | 'repos' | null>(null);
  const all = useMutation({
    mutationFn: () => post('/projects/refresh-all') as Promise<{ configured: boolean; projects?: number; failed?: number }>,
    onSuccess: (r) => {
      notifications.show(!r.configured ? { color: 'blue', message: 'The hub has no Gitea token (GITEA_ACCESS_TOKEN)' }
        : { color: r.failed ? 'yellow' : 'green', message: `Refreshed ${r.projects ?? 0} project(s)${r.failed ? `, ${r.failed} repo(s) could not be read` : ''}` });
      client.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: fail,
  });
  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target><Button variant="default" leftSection={<IconDots size={16} />} loading={all.isPending}>More</Button></Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={<IconRefresh size={14} />} onClick={() => all.mutate()}>Refresh all</Menu.Item>
          <Menu.Item leftSection={<IconGitBranch size={14} />} onClick={() => setOpen('repos')}>Find Gitea repos</Menu.Item>
          <Menu.Item leftSection={<IconTags size={14} />} onClick={() => setOpen('cats')}>Manage categories</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <CategoriesModal opened={open === 'cats'} onClose={() => setOpen(null)} />
      <RepoFinderModal opened={open === 'repos'} onClose={() => setOpen(null)} />
    </>
  );
}

export function ManageCategoriesLink() {
  const [o, setO] = useState(false);
  return (
    <>
      <Anchor component="button" type="button" size="sm" onClick={() => setO(true)}>Manage categories</Anchor>
      <CategoriesModal opened={o} onClose={() => setO(false)} />
    </>
  );
}

/* ---------- Gitea activity panel (project page) ---------- */

interface RepoAct {
  full_name: string; url?: string; default_branch?: string; ok_at?: string; fetched_at?: string; error?: string;
  commit_count_30d?: number; open_prs?: number; open_issues?: number; latest_tag?: string;
  last_commit?: { at?: string; author?: string } | null;
  recent_commits?: { sha: string; message?: string; author?: string; at?: string; url?: string }[];
  branches?: string[];
}
export interface Activity { configured: boolean; repos: RepoAct[] }

export function ActivityPanel({ slug, activity }: { slug: string; activity?: Activity }) {
  const client = useQueryClient();
  const a = activity ?? { configured: false, repos: [] };
  const refresh = useMutation({
    mutationFn: () => post(`/projects/${encodeURIComponent(slug)}/refresh`),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Activity refreshed' }); client.invalidateQueries({ queryKey: ['projects'] }); },
    onError: fail,
  });
  return (
    <SectionCard h="auto" title="Gitea activity"
      action={a.configured && a.repos.length ? <Button size="compact-sm" variant="subtle" leftSection={<IconRefresh size={14} />} loading={refresh.isPending} onClick={() => refresh.mutate()}>Refresh</Button> : undefined}>
      <Stack gap="sm">
        <Text size="xs" c="dimmed">Read from Gitea by the hub (read only). Private: not part of the public page.</Text>
        {!a.configured && <Text size="sm" c="dimmed">The hub has no Gitea token (GITEA_ACCESS_TOKEN).</Text>}
        {!a.repos.length && <Text size="sm" c="dimmed">No Gitea repo is listed for this project. Add one under Where it lives, or use Find Gitea repos on the Projects page.</Text>}
        {a.repos.map((r) => (
          <Card key={r.full_name} padding="sm" withBorder>
            <Stack gap={6}>
              <Group justify="space-between" gap="xs">
                {r.url ? <Anchor href={r.url} target="_blank" rel="noopener noreferrer" fw={600} size="sm">{r.full_name}</Anchor> : <Text fw={600} size="sm">{r.full_name}</Text>}
                <Text size="xs" c="dimmed">{r.default_branch ? `Branch ${r.default_branch}` : ''}{r.ok_at ? ` · read ${ago(r.ok_at)}` : ''}</Text>
              </Group>
              {r.error && <Text size="sm" c="red">Could not read this repo ({r.error}).{r.ok_at ? ` Showing what was read ${ago(r.ok_at)}.` : ''}</Text>}
              {!r.fetched_at && <Text size="sm" c="dimmed">Not read yet. Use Refresh.</Text>}
              {r.ok_at && (
                <>
                  <Group gap="lg">
                    {([['Commits, 30 days', r.commit_count_30d], ['Open PRs', r.open_prs], ['Open issues', r.open_issues], ['Latest tag', r.latest_tag || 'None']] as [string, unknown][]).map(([l, v]) => (
                      <div key={l}><Text fw={600}>{v == null ? '?' : String(v)}</Text><Text size="xs" c="dimmed">{l}</Text></div>
                    ))}
                  </Group>
                  {r.last_commit?.at && <Text size="xs" c="dimmed">Last commit {ago(r.last_commit.at)}{r.last_commit.author ? ` by ${r.last_commit.author}` : ''}.</Text>}
                  {r.branches && r.branches.length > 0 && <Group gap={4}>{r.branches.slice(0, 10).map((b) => <Badge key={b} size="xs" variant="outline" color="gray">{b}</Badge>)}</Group>}
                  {r.recent_commits && r.recent_commits.length > 0 && (
                    <Stack gap={2}>
                      {r.recent_commits.map((k) => (
                        <Text key={k.sha} size="xs">
                          {k.url ? <Anchor href={k.url} target="_blank" rel="noopener noreferrer" ff="monospace">{k.sha}</Anchor> : <code>{k.sha}</code>} {k.message || '(no message)'}
                          <Text span c="dimmed"> {k.author ? `${k.author}, ` : ''}{ago(k.at)}</Text>
                        </Text>
                      ))}
                    </Stack>
                  )}
                </>
              )}
            </Stack>
          </Card>
        ))}
      </Stack>
    </SectionCard>
  );
}
