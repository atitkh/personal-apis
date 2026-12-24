import { Alert, Anchor, AspectRatio, Badge, Button, Card, Center, Group, Image, MultiSelect, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Switch, Table, Tabs, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconExternalLink, IconEyeOff, IconNews, IconPhotoOff, IconPlus, IconSearch, IconTool, IconWorld } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, ReactNode, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useDirtyGuard } from '../components/dirty';
import { Fold } from '../components/Fold';
import { Ask, ConfirmModal, DeleteModal, Doomed, HistoryCompare, Revision, toast } from '../components/records';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';
import { EditableText } from './ProjectDetail';
import { MarkdownEditor, PublishControl } from './ProjectEditors';
import { MEDIA, PublicFields } from './ProjectPublic';
import { FeatureButton, PortfolioFeatured } from './PortfolioFeatured';
import { PortfolioAwards } from './PortfolioAwards';
import { ManageCategoriesLink } from './ProjectTools';
import { PaperPublication, Publication } from './Publications';

type Kind = 'project' | 'paper' | 'entry';
interface Item {
  kind: Kind; ref: string | number; public_id: number | null; title: string; summary: string | null; image: string | null; date: string | null;
  categories: string[]; tech: string[]; links: number; has_page: boolean; shown: boolean; missing: string[]; featured: number | null; citations?: number | null; through?: string[];
}
interface Board { items: Item[]; categories: { name: string; projects: number; published: number; highlights: number }[] }
interface Details {
  title: string; summary: string | null; page_md: string | null; date_text: string | null; doi: string | null; image: string | null; video: string | null;
  tech: string[]; categories: string[]; links: string[]; published: number; public_id: number | null; history?: Revision[];
}

const KINDS: Record<Kind, string> = { project: 'Project', paper: 'Paper', entry: 'Press or event' };
const COLORS: Record<Kind, string> = { project: 'blue', paper: 'cyan', entry: 'grape' };
const SITE = 'https://atitkharel.com.np';
const keyOf = (x: { kind: Kind; ref: string | number }) => `${x.kind}:${x.ref}`;
const basePath = (kind: Kind, ref: string | number) => (kind === 'entry' ? `/portfolio/entries/${ref}` : `/${kind}s/${encodeURIComponent(String(ref))}`);

// Only our own stored files can be shown here (the dashboard loads nothing from other sites).
function thumbOf(address: string | null) {
  if (address?.startsWith(MEDIA)) return `/admin/api/assets/file?group=portfolio&name=${encodeURIComponent(address.slice(MEDIA.length))}&thumb=1`;
  const old = address && /\/portfolio\/atit\/img\?id=([^&#]+)/.exec(address);
  return old ? `/admin/api/assets/file?group=portfolio-img&name=${old[1]}.png&thumb=1` : null;
}
function Picture({ address, ratio = 16 / 10 }: { address: string | null; ratio?: number }) {
  const src = thumbOf(address);
  return (
    <AspectRatio ratio={ratio} style={{ background: 'var(--mantine-color-default-hover)', overflow: 'hidden' }}>
      {src ? <Image src={src} alt="" loading="lazy" fit="cover" /> : <Center><IconPhotoOff size={32} stroke={1.3} color="var(--mantine-color-dimmed)" aria-label={address ? 'The picture is on another site' : 'No picture'} /></Center>}
    </AspectRatio>
  );
}

function State({ x }: { x: Item }) {
  if (x.shown) return x.missing.length ? <Badge size="xs" variant="light" color="orange" tt="none">No {x.missing.join(', ')}</Badge> : null;
  if (x.through?.length) return <Badge size="xs" variant="light" color="teal" tt="none">Through {x.through[0]}</Badge>;
  return <Badge size="xs" variant="light" color="gray" tt="none">Hidden</Badge>;
}

function ItemCard({ x, onOpen }: { x: Item; onOpen: () => void }) {
  return (
    <UnstyledButton onClick={onOpen} aria-label={`${x.title}, ${KINDS[x.kind]}${x.shown ? '' : ', not on the website'}`} style={{ height: '100%' }}>
      <Card p={0} h="100%" style={{ opacity: x.shown || x.through?.length ? 1 : 0.75 }}>
        <Picture address={x.image} />
        <Stack gap={6} p="sm">
          <Text size="sm" fw={600} lineClamp={2}>{x.title}</Text>
          {x.summary && <Text size="xs" c="dimmed" lineClamp={2}>{x.summary}</Text>}
          <Group gap={4}>
            <Badge size="xs" variant="light" color={COLORS[x.kind]} tt="none">{KINDS[x.kind]}</Badge>
            <State x={x} />
            {x.featured && <Badge size="xs" variant="light" color="yellow" tt="none">Featured</Badge>}
            {!!x.citations && <Badge size="xs" variant="outline" color="gray" tt="none">{x.citations} {x.citations === 1 ? 'citation' : 'citations'}</Badge>}
          </Group>
          <Text size="xs" c="dimmed">{[x.date, x.categories.join(', ')].filter(Boolean).join(' · ')}</Text>
        </Stack>
      </Card>
    </UnstyledButton>
  );
}

function ItemTable({ items, onOpen }: { items: Item[]; onOpen: (x: Item) => void }) {
  return (
    <Card padding={0}>
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing="xs" horizontalSpacing="md" highlightOnHover>
          <Table.Thead><Table.Tr>{['', 'Title', 'Kind', 'Categories', 'Date', 'Page', 'Website'].map((h, i) => <Table.Th key={i}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>{items.map((x) => (
            <Table.Tr key={keyOf(x)} style={{ cursor: 'pointer' }} onClick={() => onOpen(x)}>
              <Table.Td w={76}><div style={{ width: 56, borderRadius: 6, overflow: 'hidden' }}><Picture address={x.image} ratio={4 / 3} /></div></Table.Td>
              <Table.Td><Anchor component="button" type="button" size="sm" fw={600} c="inherit" ta="left" onClick={(e) => { e.stopPropagation(); onOpen(x); }}>{x.title}</Anchor></Table.Td>
              <Table.Td><Badge size="xs" variant="light" color={COLORS[x.kind]} tt="none">{KINDS[x.kind]}</Badge></Table.Td>
              <Table.Td><Text size="xs">{x.categories.join(', ') || '-'}</Text></Table.Td>
              <Table.Td><Text size="xs">{x.date || '-'}</Text></Table.Td>
              <Table.Td><Text size="xs" c="dimmed">{x.has_page ? 'Yes' : '-'}</Text></Table.Td>
              <Table.Td>{x.shown && !x.missing.length ? <Badge size="xs" variant="light" color="teal" tt="none">Shown</Badge> : <State x={x} />}</Table.Td>
            </Table.Tr>
          ))}</Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Card>
  );
}

// Everything that can show a changed portfolio record.
function useRefresh() {
  const client = useQueryClient();
  return () => Promise.all(['portfolio', 'projects', 'papers', 'assets'].map((k) => client.invalidateQueries({ queryKey: [k] })));
}

function useSaver(path: string) {
  const refresh = useRefresh();
  return async (body: object, method = 'PATCH', sub = '') => {
    try {
      await api(`${path}${sub}`, { method, body: JSON.stringify(body) });
      await refresh();
      toast('Saved');
      return true;
    } catch (e) { toast((e as Error).message, 'red'); return false; }
  };
}

function PaperWindow({ slug }: { slug: string }) {
  const path = basePath('paper', slug);
  const q = useQuery({ queryKey: ['papers', 'detail', slug], queryFn: () => api<Publication & { status: string; title: string }>(path) });
  const save = useSaver(path);
  if (!q.data) return q.isError ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={300} />;
  return (
    <Stack>
      <PaperPublication slug={slug} p={q.data} save={save} />
      <Anchor component={Link} to={`/papers/${encodeURIComponent(slug)}`} size="sm">Open the paper</Anchor>
    </Stack>
  );
}

// Projects and press or events hold the same public fields, so they share this window.
function EntryWindow({ x, onClose }: { x: Item; onClose: () => void }) {
  const path = basePath(x.kind, x.ref);
  const q = useQuery({ queryKey: ['portfolio', 'record', path], queryFn: () => api<Details>(path) });
  const save = useSaver(path);
  const refresh = useRefresh();
  const [history, setHistory] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const r = q.data;
  if (!r) return q.isError ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={400} />;
  const own = x.kind === 'entry';
  const restore = (rev: number) => setAsk({ title: `Restore revision ${rev}?`, body: 'The entry goes back to how it was then, as a new revision. Whether it is shown does not change.', confirm: 'Restore', run: () => save({ rev }, 'POST', '/restore') });
  return (
    <Stack>
      <Group align="flex-start" gap="md">
        <div style={{ flex: '1 1 220px', maxWidth: 340, borderRadius: 'var(--mantine-radius-md)', overflow: 'hidden' }}><Picture address={r.image} /></div>
        <Stack gap="xs" style={{ flex: '2 1 260px', minWidth: 0 }}>
          <Group gap="xs"><Badge variant="light" color={COLORS[x.kind]} tt="none">{KINDS[x.kind]}</Badge>{r.date_text && <Text size="sm" c="dimmed">{r.date_text}</Text>}</Group>
          {own ? <Switch label="Show on website" checked={!!r.published} onChange={(e) => save({ show: e.currentTarget.checked }, 'PUT', '/website')} />
            : <PublishControl base={path} published={!!r.published} onDone={refresh} />}
          {r.links.map((u) => <Anchor key={u} href={u} target="_blank" rel="noreferrer" size="sm" truncate>{u.replace(/^https?:\/\/(www\.)?/, '')}</Anchor>)}
          <Group gap="xs">
            {!!r.published && !!r.page_md && r.public_id != null && <Button size="xs" variant="default" component="a" href={`${SITE}/more/${r.public_id}`} target="_blank" rel="noreferrer" leftSection={<IconExternalLink size={14} />}>Page on the website</Button>}
            {!own && <Button size="xs" variant="default" component={Link} to={`/projects/${encodeURIComponent(String(x.ref))}`}>Open the project</Button>}
            {own && <Button size="xs" variant="default" onClick={() => setHistory(!history)}>{history ? 'Hide history' : 'History'}</Button>}
            {own && <Button size="xs" variant="light" color="red" onClick={() => setDoomed({ path, title: `Delete ${r.title}?`, goes: ['This entry and its page text', `${r.history?.length ?? 0} revisions`], stays: ['Its pictures and PDFs (they stay in Assets)'], after: onClose })}>Delete…</Button>}
          </Group>
        </Stack>
      </Group>
      {own && history && <HistoryCompare path={path} current={r} history={r.history ?? []} onRestore={restore} />}
      <EditableText title="Description" value={r.summary} max={2000} save={(v) => save({ summary: v || null })} />
      <PublicFields p={r} save={save} noun={own ? 'entry' : 'project'} />
      <MarkdownEditor title="Detail page" value={r.page_md} max={100000} save={(v) => save({ page_md: v.trim() ? v : null })} />
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="portfolio" onClose={() => setDoomed(null)} />
    </Stack>
  );
}

function NewEntry({ categories, onClose, onMade }: { categories: string[]; onClose: () => void; onMade: (id: number) => void }) {
  const refresh = useRefresh();
  const [d, setD] = useState({ title: '', date_text: '', categories: [] as string[], link: '' });
  const [busy, setBusy] = useState(false);
  useDirtyGuard(!busy && !!(d.title || d.date_text || d.link || d.categories.length));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ id: number }>('/portfolio/entries', { method: 'POST', body: JSON.stringify({ title: d.title.trim(), date_text: d.date_text.trim() || null, categories: d.categories, links: d.link.trim() ? [d.link.trim()] : [] }) });
      await refresh();
      onMade(r.id);
    } catch (err) { toast((err as Error).message, 'red'); setBusy(false); }
  };
  return (
    <DetailModal title="New press or event entry" size="min(560px, 94vw)" onClose={onClose}>
      <form onSubmit={submit}>
        <Stack>
          <Text size="sm" c="dimmed">For press, talks and events. Projects and papers are added on their own pages. It stays hidden until you show it.</Text>
          <TextInput label="Title" required maxLength={120} value={d.title} onChange={(e) => { const title = e.currentTarget.value; setD((o) => ({ ...o, title })); }} data-autofocus />
          <TextInput label="Date as shown" placeholder="April 28, 2026" maxLength={40} value={d.date_text} onChange={(e) => { const date_text = e.currentTarget.value; setD((o) => ({ ...o, date_text })); }} />
          <MultiSelect label="Categories" data={categories} value={d.categories} onChange={(v) => setD((o) => ({ ...o, categories: v }))} />
          <TextInput label="Link" placeholder="https://" maxLength={500} value={d.link} onChange={(e) => { const link = e.currentTarget.value; setD((o) => ({ ...o, link })); }} />
          <Group justify="flex-end"><Button type="submit" loading={busy} disabled={!d.title.trim()}>Add and continue</Button></Group>
        </Stack>
      </form>
    </DetailModal>
  );
}

function Categories({ list }: { list: Board['categories'] }) {
  return (
    <SectionCard h="auto" title="Categories" description="The website's filter bar shows the ones in use, in this order." action={<ManageCategoriesLink />}>
      <Group gap={6}>{list.map((c) => { const n = c.published + c.highlights; return <Badge key={c.name} variant="light" color={n ? 'teal' : 'gray'} tt="none">{c.name} · {n}</Badge>; })}</Group>
    </SectionCard>
  );
}

export function Portfolio() {
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['portfolio', 'board'], queryFn: () => api<Board>('/portfolio/board') });
  const get = (k: string) => params.get(k) ?? '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };
  if (!q.data) return q.isError ? <Alert color="red" title="Could not load the portfolio">{q.error.message}</Alert> : <Stack><Skeleton h={36} /><Skeleton h={400} /></Stack>;
  const { items, categories } = q.data;
  const [kind, category, state, words] = [get('kind'), get('category'), get('state') || 'shown', get('q')];
  const needle = words.trim().toLowerCase();
  const inState = (x: Item, s: string) => (s === 'all' ? true : s === 'hidden' ? !x.shown : s === 'gaps' ? x.missing.length > 0 : x.shown);
  // A search looks through hidden records too: a link from Assets or the search box may point at one.
  const shown = items.filter((x) => (needle && !get('state') ? true : inState(x, state)) && (!kind || x.kind === kind) && (!category || x.categories.includes(category))
    && (!needle || [x.title, x.summary, ...x.categories, ...x.tech].some((t) => t?.toLowerCase().includes(needle))));
  const count = (s: string) => items.filter((x) => inState(x, s)).length;
  const open = items.find((x) => keyOf(x) === get('open'));
  const show = (x: { kind: Kind; ref: string | number }) => set({ open: keyOf(x) });
  const close = () => set({ open: '' });
  const table = get('view') === 'table';
  const tab = ['awards', 'featured'].includes(get('tab')) ? get('tab') : 'entries';
  const filtered = !!(kind || category || needle || get('state'));
  const stat = (s: string, label: string, detail: string, icon: typeof IconWorld, color?: string): ReactNode => (
    <StatCard label={label} value={count(s)} detail={detail} icon={icon} color={color} active={state === s} onClick={() => set({ state: s === 'shown' ? '' : s })} />
  );
  return (
    <Stack>
      <PageHeader title="Portfolio" description="Everything on your website, and what could be."
        actions={<Button variant="default" component="a" href={SITE} target="_blank" rel="noreferrer" leftSection={<IconExternalLink size={16} />}>Website</Button>} />
      <Tabs value={tab} onChange={(v) => setParams(v && v !== 'entries' ? { tab: v } : {}, { replace: true })}>
        <Tabs.List><Tabs.Tab value="entries">Entries</Tabs.Tab><Tabs.Tab value="featured">Featured</Tabs.Tab><Tabs.Tab value="awards">Awards</Tabs.Tab></Tabs.List>
      </Tabs>
      {tab === 'awards' ? <PortfolioAwards linkable={items} /> : tab === 'featured' ? <PortfolioFeatured items={items} thumbOf={thumbOf} /> : <>
      <Group justify="space-between" gap="sm">
        <Text size="sm" c="dimmed" aria-live="polite">{shown.length} of {items.length} projects, papers, press and events</Text>
        <Group gap="sm">
          <SegmentedControl aria-label="View" value={table ? 'table' : 'cards'} onChange={(v) => set({ view: v === 'table' ? v : '' })} data={[{ value: 'cards', label: 'Cards' }, { value: 'table', label: 'Table' }]} />
          <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>New entry</Button>
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
        {stat('shown', 'On the website', 'what visitors see', IconWorld, 'teal')}
        {stat('gaps', 'To complete', 'no picture, text or link', IconTool, 'orange')}
        {stat('hidden', 'Hidden', 'private or not shown', IconEyeOff, 'gray')}
        {stat('all', 'All', 'shown and hidden', IconNews)}
      </SimpleGrid>
      <Card padding="sm">
        <Group gap="sm">
          <TextInput style={{ flex: '1 1 220px' }} leftSection={<IconSearch size={16} />} placeholder="Search the portfolio" aria-label="Search the portfolio" value={words} onChange={(e) => set({ q: e.currentTarget.value })} />
          <SegmentedControl aria-label="Kind" size="xs" value={kind} onChange={(v) => set({ kind: v })} data={[{ value: '', label: 'All' }, { value: 'project', label: 'Projects' }, { value: 'paper', label: 'Papers' }, { value: 'entry', label: 'Press & events' }]} />
          <Select aria-label="Category" w={{ base: '100%', xs: 200 }} allowDeselect={false} value={category} onChange={(v) => set({ category: v ?? '' })} data={[{ value: '', label: 'Any category' }, ...categories.map((c) => ({ value: c.name, label: c.name }))]} />
          {filtered && <Button variant="subtle" size="compact-sm" onClick={() => set({ kind: '', category: '', state: '', q: '' })}>Clear filters</Button>}
        </Group>
      </Card>
      {!shown.length ? <Card><EmptyState icon={IconSearch}>{state === 'gaps' ? 'Everything on the website has a picture, a description and a link.' : 'Nothing matches. Try other words or clear a filter.'}</EmptyState></Card>
        : table ? <ItemTable items={shown} onOpen={show} />
          : <SimpleGrid cols={{ base: 2, sm: 3, lg: 4, xl: 5 }} spacing="sm">{shown.map((x) => <ItemCard key={keyOf(x)} x={x} onOpen={() => show(x)} />)}</SimpleGrid>}
      <Fold label="Categories"><Categories list={categories} /></Fold>
      </>}
      {open && (
        <DetailModal key={keyOf(open)} title={open.title} size="min(900px, 94vw)" onClose={close}>
          <FeatureButton x={open} items={items} />
          {open.kind === 'paper' ? <PaperWindow slug={String(open.ref)} /> : <EntryWindow x={open} onClose={close} />}
        </DetailModal>
      )}
      {adding && <NewEntry categories={categories.map((c) => c.name)} onClose={() => setAdding(false)} onMade={(id) => { setAdding(false); show({ kind: 'entry', ref: id }); }} />}
    </Stack>
  );
}
