import { Alert, Anchor, Badge, Box, Card, Group, Select, SimpleGrid, Skeleton, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { QuickAdd } from './QuickAdd';

interface Project {
  slug: string;
  title: string;
  summary?: string | null;
  next_step?: string | null;
  status: string;
  published?: number | boolean;
  categories?: string[];
  repo_count?: number;
  location_count?: number;
  na?: string[] | null;
  last_touched_at?: string | null;
  last_log_at?: string | null;
  updated_at: string;
}
interface Category {
  name: string;
}

export const STATUSES: [string, string, string][] = [
  ['active', 'Active', 'green'],
  ['paused', 'Paused', 'yellow'],
  ['idea', 'Idea', 'blue'],
  ['shipped', 'Shipped', 'teal'],
  ['archived', 'Archived', 'gray'],
];
const VIS: [string, string][] = [['published', 'Published'], ['private', 'Private']];
const ACT: [string, string][] = [['recent', 'Recently touched'], ['stale', 'Stale 21+ days'], ['needs', 'Needs details']];
const SORTS: [string, string][] = [['touched', 'Recently touched'], ['edited', 'Recently edited'], ['name', 'Name']];
const STALE_MS = 21 * 86400000;

const ms = (t?: string | null) => (t ? Date.parse(t) || 0 : 0);
const stamp = (p: Project) => Math.max(ms(p.last_touched_at), ms(p.last_log_at), ms(p.updated_at));
const byTitle = (a: Project, b: Project) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
const naHas = (p: Project, k: string) => Array.isArray(p.na) && p.na.includes(k);
const isStale = (p: Project) => p.status === 'active' && !!p.last_touched_at && Date.now() - ms(p.last_touched_at) >= STALE_MS;
const needsDetails = (p: Project) => (!p.repo_count && !naHas(p, 'no_repo')) || (!p.location_count && !naHas(p, 'no_location'));

function sorter(sort: string): (a: Project, b: Project) => number {
  if (sort === 'name') return byTitle;
  if (sort === 'edited') return (a, b) => ms(b.updated_at) - ms(a.updated_at);
  return (a, b) => stamp(b) - stamp(a) || byTitle(a, b);
}

function ago(t: string): string {
  const d = Math.max(0, Date.now() - Date.parse(t));
  const days = Math.floor(d / 86400000);
  if (days >= 1) return days === 1 ? 'yesterday' : `${days} days ago`;
  const h = Math.floor(d / 3600000);
  return h >= 1 ? `${h} h ago` : 'just now';
}

function missingOf(p: Project): string[] {
  const out: string[] = [];
  if (!p.repo_count && !naHas(p, 'no_repo')) out.push('repo');
  if (!p.location_count && !naHas(p, 'no_location')) out.push('location');
  return out;
}

function ProjectCard({ p, color }: { p: Project; color: string }) {
  const navigate = useNavigate();
  const missing = missingOf(p);
  const cats = (p.categories ?? []).slice(0, 2);
  const extra = (p.categories ?? []).length - cats.length;
  const stale = isStale(p);
  const touched = p.last_touched_at ? `Touched ${ago(p.last_touched_at)}` : `Edited ${ago(p.updated_at)}`;
  return (
    <Card withBorder padding="sm" radius="md" onClick={() => navigate(`/projects/${p.slug}`)} style={{ cursor: 'pointer' }}>
      <Stack gap={4}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Anchor component={Link} to={`/projects/${p.slug}`} fw={600} onClick={(e) => e.stopPropagation()}>
            {p.title}
          </Anchor>
          <Badge size="xs" color={color} variant="light">{p.status}</Badge>
        </Group>
        {p.next_step ? (
          <Text size="sm" lineClamp={2}><Text span c="dimmed">Next: </Text>{p.next_step}</Text>
        ) : p.summary ? (
          <Text size="sm" lineClamp={2}>{p.summary}</Text>
        ) : p.status === 'active' || p.status === 'paused' ? (
          <Text size="sm" c="orange">No next step yet</Text>
        ) : null}
        <Group gap={6}>
          {cats.map((c) => <Badge key={c} size="xs" variant="outline" color="gray">{c}</Badge>)}
          {extra > 0 && <Text size="xs" c="dimmed">+{extra}</Text>}
          <Text size="xs" c={stale ? 'orange' : 'dimmed'}>{touched}</Text>
          {!p.published && <Text size="xs" c="dimmed">Private</Text>}
          {missing.length > 0 && <Text size="xs" c="orange">Needs {missing.join(', ')}</Text>}
        </Group>
      </Stack>
    </Card>
  );
}

export function Projects() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const f = {
    status: STATUSES.some(([k]) => k === get('status')) ? get('status') : '',
    vis: VIS.some(([k]) => k === get('vis')) ? get('vis') : '',
    act: ACT.some(([k]) => k === get('act')) ? get('act') : '',
    cat: get('cat').slice(0, 40),
    sort: SORTS.some(([k]) => k === get('sort')) ? get('sort') : 'touched',
    q: get('q').trim().slice(0, 80),
  };
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v && !(k === 'sort' && v === 'touched')) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const list = useQuery({ queryKey: ['projects', 'list'], queryFn: () => api<{ projects: Project[] }>('/projects?limit=200') });
  const cats = useQuery({ queryKey: ['projects', 'categories'], queryFn: () => api<{ categories: Category[] }>('/projects/categories') });
  const matched = useQuery({
    queryKey: ['projects', 'search', f.q],
    enabled: !!f.q,
    queryFn: () => api<{ projects: Project[] }>(`/projects?limit=200&q=${encodeURIComponent(f.q)}`),
  });

  if (list.isLoading) return <Stack><Skeleton h={36} /><Skeleton h={300} /></Stack>;
  if (list.isError) return <Alert color="red" title="Could not load projects">{(list.error as Error).message}</Alert>;

  const rows = list.data?.projects ?? [];
  const n = (pred: (p: Project) => boolean) => rows.filter(pred).length;
  const needle = f.q.toLowerCase();
  const slugs = matched.data ? new Set(matched.data.projects.map((p) => p.slug)) : null;
  const shown = rows
    .filter((p) =>
      (!f.status || p.status === f.status) &&
      (!f.vis || (f.vis === 'published') === !!p.published) &&
      (f.act !== 'recent' || p.last_touched_at) &&
      (f.act !== 'stale' || isStale(p)) &&
      (f.act !== 'needs' || needsDetails(p)) &&
      (!f.cat || (p.categories ?? []).includes(f.cat)) &&
      (!needle || (slugs ? slugs.has(p.slug) : [p.title, p.slug, p.summary, (p.categories ?? []).join(' '), p.next_step].some((t) => t && String(t).toLowerCase().includes(needle)))),
    )
    .sort(sorter(f.sort));
  const counts = { recent: n((p) => !!p.last_touched_at), stale: n(isStale), needs: n(needsDetails) };
  const catList = cats.data?.categories ?? [];
  const columns = STATUSES.filter(([k]) => !f.status || k === f.status);
  const anyFilter = !!(f.status || f.vis || f.act || f.cat || f.q);

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start">
      <Group gap="xs">
        <Badge component="button" size="lg" variant={f.status === '' ? 'filled' : 'light'} color="gray" style={{ cursor: 'pointer' }} onClick={() => set({ status: '' })}>
          All {rows.length}
        </Badge>
        {STATUSES.map(([k, label, color]) => (
          <Badge key={k} component="button" size="lg" color={color} variant={f.status === k ? 'filled' : 'light'} style={{ cursor: 'pointer' }} onClick={() => set({ status: k })}>
            {label} {n((p) => p.status === k)}
          </Badge>
        ))}
      </Group>
        <QuickAdd categories={catList.map((c) => c.name)} />
      </Group>
      <Group gap="sm" align="flex-end">
        <TextInput
          key={f.q}
          placeholder="Search projects"
          aria-label="Search projects"
          defaultValue={f.q}
          onKeyDown={(e) => { if (e.key === 'Enter') set({ q: e.currentTarget.value.trim() }); }}
          onBlur={(e) => { if (e.currentTarget.value.trim() !== f.q) set({ q: e.currentTarget.value.trim() }); }}
        />
        <Select aria-label="Visibility" value={f.vis} onChange={(v) => set({ vis: v ?? '' })} allowDeselect={false}
          data={[{ value: '', label: 'Any visibility' }, ...VIS.map(([k, l]) => ({ value: k, label: `${l}, ${n((p) => (k === 'published') === !!p.published)}` }))]} />
        <Select aria-label="State" value={f.act} onChange={(v) => set({ act: v ?? '' })} allowDeselect={false}
          data={[{ value: '', label: 'Any state' }, ...ACT.map(([k, l]) => ({ value: k, label: `${l}, ${counts[k as keyof typeof counts]}` }))]} />
        {catList.length > 0 && (
          <Select aria-label="Category" value={f.cat} onChange={(v) => set({ cat: v ?? '' })} allowDeselect={false}
            data={[{ value: '', label: 'Any category' }, ...catList.map((c) => ({ value: c.name, label: `${c.name}, ${n((p) => (p.categories ?? []).includes(c.name))}` }))]} />
        )}
        <Select aria-label="Sort" value={f.sort} onChange={(v) => set({ sort: v ?? 'touched' })} allowDeselect={false}
          data={SORTS.map(([k, l]) => ({ value: k, label: `Sort: ${l}` }))} />
        {anyFilter && <Anchor component="button" size="sm" onClick={() => set({ status: '', vis: '', act: '', cat: '', q: '' })}>Clear filters</Anchor>}
      </Group>
      <Text size="sm" c="dimmed" aria-live="polite">{anyFilter ? `${shown.length} of ` : ''}{rows.length} projects</Text>
      {!rows.length ? (
        <Alert color="gray" title="No projects yet" />
      ) : !shown.length ? (
        <Alert color="gray" title="No project matches">Try other words or clear a filter.</Alert>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: Math.min(columns.length, 2), lg: Math.min(columns.length, 3), xl: columns.length }} spacing="md">
          {columns.map(([k, label, color]) => {
            const items = shown.filter((p) => p.status === k);
            return (
              <Box key={k}>
                <Group gap="xs" mb="xs"><Title order={5}>{label}</Title><Badge size="sm" color={color} variant="light">{items.length}</Badge></Group>
                <Stack gap="xs">{items.map((p) => <ProjectCard key={p.slug} p={p} color={color} />)}</Stack>
              </Box>
            );
          })}
        </SimpleGrid>
      )}
    </Stack>
  );
}
