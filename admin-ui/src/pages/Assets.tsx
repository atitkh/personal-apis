import { Alert, Anchor, Badge, Box, Button, Card, Center, CopyButton, FileButton, Group, Image, Loader, Modal, Overlay, Select, SimpleGrid, Skeleton, Stack, Table, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconCheck, IconCube, IconDownload, IconEyeOff, IconFileTypePdf, IconFileUnknown, IconLink, IconPhoto, IconReplace, IconSearch, IconTrash, IconUnlink, IconUpload, IconWorld, type Icon } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useState, type DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { when } from '../components/records';
import { EmptyState, PageHeader, StatCard } from '../components/ui';
import { recordPath } from '../shell/links';

const ModelView = lazy(() => import('../components/ModelView'));

interface Use { domain: string; id: string | number; title: string; published?: boolean }
interface Asset {
  group: string; name: string; type: 'picture' | 'animation' | '3d' | 'pdf'; bytes: number; added: string | null;
  access: 'public' | 'hidden' | 'private'; uses: Use[]; unused: boolean; site?: boolean; url?: string; source?: string | null; title?: string | null; kept?: string;
}

const GROUPS: Record<string, string> = {
  portfolio: 'Portfolio media', 'portfolio-img': 'Portfolio folder: images', 'portfolio-pdf': 'Portfolio folder: PDFs',
  wardrobe: 'Wardrobe photos', 'vehicle-photos': 'Vehicle photos', 'vehicle-models': 'Vehicle 3D models',
};
const TYPES = { picture: 'Picture', animation: 'Animation', '3d': '3D file', pdf: 'PDF' };
const ACCESS = {
  public: { label: 'Public', color: 'teal', why: 'Anyone with the link can open it.' },
  hidden: { label: 'Hidden', color: 'orange', why: 'Nothing public uses it, so the public link does not work yet. It does once a published project or a paper on the website uses it.' },
  private: { label: 'Private', color: 'gray', why: 'Only this dashboard can open it.' },
};
const PAGE = 48;
const size = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fileUrl = (a: Asset, thumb = false) => `/admin/api/assets/file?group=${a.group}&name=${encodeURIComponent(a.name)}${thumb ? '&thumb=1' : ''}`;
const nameOf = (a: Asset) => a.title ?? a.uses[0]?.title ?? (a.site ? 'Website itself' : 'Not used');
const useful = (a: Asset) => (a.type === 'picture' || a.type === 'animation');

const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.pdf,.glb';
const send = <T,>(path: string, method: string, file: File) => api<T>(path, { method, headers: { 'Content-Type': 'application/octet-stream' }, body: file });
const fail = (title: string) => (e: Error) => notifications.show({ color: 'red', title, message: e.message });

function Preview({ a }: { a: Asset }) {
  if (useful(a)) return <Image src={fileUrl(a, true)} alt="" loading="lazy" h="100%" w="100%" fit="contain" />;
  const I: Icon = a.type === 'pdf' ? IconFileTypePdf : a.name.endsWith('.glb') ? IconCube : IconFileUnknown;
  return <Center h="100%"><I size={44} stroke={1.3} color="var(--mantine-color-dimmed)" /></Center>;
}

function AssetCard({ a, onOpen }: { a: Asset; onOpen: () => void }) {
  return (
    <UnstyledButton onClick={onOpen} aria-label={`${nameOf(a)}, ${TYPES[a.type]}, ${size(a.bytes)}`}><Card p={0}>
      <Box h={150} style={{ background: 'var(--mantine-color-default-hover)' }}><Preview a={a} /></Box>
      <Stack gap={4} p="xs">
        <Text size="sm" fw={600} truncate c={a.unused ? 'dimmed' : undefined}>{nameOf(a)}{a.uses.length > 1 ? ` +${a.uses.length - 1}` : ''}</Text>
        <Group justify="space-between" gap={4} wrap="nowrap">
          <Text size="xs" c="dimmed" truncate>{TYPES[a.type]} · {size(a.bytes)}</Text>
          <Badge size="xs" variant="light" color={a.unused ? 'red' : a.kept ? 'gray' : ACCESS[a.access].color} style={{ flexShrink: 0 }}>{a.unused ? 'Unused' : a.kept ? 'Old link' : ACCESS[a.access].label}</Badge>
        </Group>
      </Stack>
    </Card></UnstyledButton>
  );
}

// Rename, replace and delete, for portfolio files only. The website's own files are named in its code, so they stay as they are.
function Manage({ a, onMoved }: { a: Asset; onMoved: (name: string | null) => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(a.title ?? '');
  const [next, setNext] = useState<File | null>(null);
  const [ask, setAsk] = useState(false);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['assets'] }), qc.invalidateQueries({ queryKey: ['projects'] }), qc.invalidateQueries({ queryKey: ['papers'] })]);
  const rename = useMutation({ mutationFn: () => api(`/assets/portfolio/${a.name}`, { method: 'PATCH', body: JSON.stringify({ title }) }), onSuccess: async () => { await refresh(); notifications.show({ message: 'Name saved.' }); }, onError: fail('Could not save the name') });
  const replace = useMutation({
    mutationFn: (f: File) => send<{ name: string }>(`/assets/portfolio/${a.name}`, 'PUT', f),
    onSuccess: async (d) => { setNext(null); await refresh(); onMoved(d.name); notifications.show({ message: 'Replaced. The old file is under Unused until you delete it.' }); },
    onError: fail('Could not replace the file'),
  });
  const remove = useMutation({
    mutationFn: () => api(`/assets/file?group=${a.group}&name=${encodeURIComponent(a.name)}`, { method: 'DELETE' }),
    onSuccess: async () => { setAsk(false); onMoved(null); await refresh(); notifications.show({ message: 'Deleted.' }); }, onError: fail('Could not delete the file'),
  });
  if (!a.group.startsWith('portfolio')) return null;
  if (a.kept) return <Text size="sm" c="dimmed">This file moved to the portfolio media. Its old link forwards to <Anchor inherit component="button" type="button" onClick={() => onMoved(a.kept!)}>the current file</Anchor>, which is the one to change. This copy stays as a fallback.</Text>;
  if (a.site) return <Text size="sm" c="dimmed">The website's own code asks for this file by name, so it can only be changed together with the website.</Text>;
  const mine = a.group === 'portfolio';
  return (
    <>
      {mine && <Group gap="xs" align="flex-end">
        <TextInput style={{ flex: '1 1 200px' }} label="Name" placeholder={a.uses[0]?.title ?? 'A name to find it by'} maxLength={120} value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Button variant="default" disabled={title.trim() === (a.title ?? '')} loading={rename.isPending} onClick={() => rename.mutate()}>Save name</Button>
      </Group>}
      <Group gap="xs">
        {mine && <FileButton onChange={setNext} accept={ACCEPT}>{(props) => <Button {...props} size="xs" variant="default" leftSection={<IconReplace size={16} />}>Replace file</Button>}</FileButton>}
        {a.unused ? <Button size="xs" variant="light" color="red" leftSection={<IconTrash size={16} />} onClick={() => setAsk(true)}>Delete</Button>
          : <Text size="xs" c="dimmed">It can be deleted once nothing uses it.</Text>}
      </Group>
      <Modal opened={!!next} onClose={() => setNext(null)} title="Replace this file?">
        <Stack>
          <Text size="sm">{a.uses.length ? <>These will show <b>{next?.name}</b> instead: {a.uses.map((u) => u.title).join(', ')}.{a.access === 'public' ? ' The public site changes right away.' : ''}</> : <>Nothing uses this file yet, so <b>{next?.name}</b> is simply added next to it.</>}</Text>
          <Group justify="flex-end"><Button variant="default" onClick={() => setNext(null)}>Cancel</Button><Button loading={replace.isPending} onClick={() => next && replace.mutate(next)}>Replace</Button></Group>
        </Stack>
      </Modal>
      <Modal opened={ask} onClose={() => setAsk(false)} title="Delete this file?">
        <Stack>
          <Text size="sm">Nothing in the hub uses it. {a.access === 'public' ? 'Its public link stops working, so check that you have not shared it anywhere. ' : ''}{mine ? 'This cannot be undone.' : 'A copy stays in the git history.'}</Text>
          <Group justify="flex-end"><Button variant="default" onClick={() => setAsk(false)}>Cancel</Button><Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button></Group>
        </Stack>
      </Modal>
    </>
  );
}

function AssetDetail({ a, onClose, onMoved }: { a: Asset; onClose: () => void; onMoved: (name: string | null) => void }) {
  return (
    <DetailModal title={nameOf(a)} onClose={onClose} size="min(900px, 94vw)">
      <Stack>
        <Box h={a.name.endsWith('.glb') ? 420 : { base: 260, sm: 420 }} style={{ background: 'var(--mantine-color-default-hover)', borderRadius: 'var(--mantine-radius-md)', overflow: 'hidden' }}>
          {useful(a) ? <Image src={fileUrl(a)} alt={nameOf(a)} h="100%" w="100%" fit="contain" />
            : a.name.endsWith('.glb') ? <Suspense fallback={<Center h="100%"><Loader /></Center>}><ModelView src={fileUrl(a)} label={nameOf(a)} height={420} /></Suspense>
              : <Preview a={a} />}
        </Box>
        <Group gap="xs">
          {a.url && <CopyButton value={a.url}>{({ copied, copy }) => <Button size="xs" leftSection={copied ? <IconCheck size={16} /> : <IconLink size={16} />} onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Button>}</CopyButton>}
          <Button size="xs" variant="default" component="a" href={fileUrl(a)} download={a.name.split('/').pop()} leftSection={<IconDownload size={16} />}>Download</Button>
        </Group>
        <Manage key={a.name} a={a} onMoved={onMoved} />
        <Table withRowBorders={false} verticalSpacing={4}>
          <Table.Tbody>
            <Table.Tr><Table.Td w={90} valign="top"><Text size="sm" c="dimmed">Used by</Text></Table.Td><Table.Td>
              {a.uses.length ? <Stack gap={2}>{a.uses.map((u) => (
                <Group key={`${u.domain}:${u.id}`} gap="xs"><Anchor size="sm" component={Link} to={recordPath(u.domain, u.id, { title: u.title })}>{u.title}</Anchor>{u.published === false && <Badge size="xs" variant="light" color="gray">Not published</Badge>}</Group>
              ))}</Stack> : <Text size="sm">{a.site ? 'The website itself' : a.kept ? 'Its old link only' : 'Nothing'}</Text>}
            </Table.Td></Table.Tr>
            <Table.Tr><Table.Td><Text size="sm" c="dimmed">Access</Text></Table.Td><Table.Td><Text size="sm"><b>{ACCESS[a.access].label}.</b> {ACCESS[a.access].why}</Text></Table.Td></Table.Tr>
            <Table.Tr><Table.Td><Text size="sm" c="dimmed">Kept in</Text></Table.Td><Table.Td><Text size="sm">{GROUPS[a.group]} · {TYPES[a.type]}, {size(a.bytes)}</Text></Table.Td></Table.Tr>
            {(a.source || a.added) && <Table.Tr><Table.Td><Text size="sm" c="dimmed">Came from</Text></Table.Td><Table.Td><Text size="sm">{a.source ?? 'Uploaded'}{a.added ? `, ${when(a.added)}` : ''}</Text></Table.Td></Table.Tr>}
            <Table.Tr><Table.Td><Text size="sm" c="dimmed">File</Text></Table.Td><Table.Td><Text size="sm" ff="monospace" style={{ wordBreak: 'break-all' }}>{a.name}</Text></Table.Td></Table.Tr>
          </Table.Tbody>
        </Table>
      </Stack>
    </DetailModal>
  );
}

export function Assets() {
  const [params, setParams] = useSearchParams();
  const [count, setCount] = useState(PAGE);
  const q = useQuery({ queryKey: ['assets'], queryFn: () => api<{ files: Asset[] }>('/assets') });
  const all = q.data?.files ?? [];
  const qc = useQueryClient();
  const [over, setOver] = useState(false);
  // One after the other: the hub converts each file before it answers.
  const upload = useMutation({
    mutationFn: async (list: File[]) => {
      const done: { name: string; existed: boolean }[] = []; const failed: string[] = [];
      for (const f of list) {
        try { done.push(await send(`/assets/portfolio?title=${encodeURIComponent(f.name.replace(/\.[^.]+$/, ''))}`, 'POST', f)); } catch (e) { failed.push(`${f.name}: ${(e as Error).message}`); }
      }
      return { done, failed };
    },
    onSuccess: async ({ done, failed }) => {
      await qc.invalidateQueries({ queryKey: ['assets'] });
      if (failed.length) notifications.show({ color: 'red', title: 'Not uploaded', message: failed.join(' '), autoClose: 10000 });
      const had = done.filter((d) => d.existed).length;
      if (done.length) notifications.show({ message: `${done.length === 1 ? 'File' : `${done.length} files`} uploaded${had ? `, ${had === done.length ? 'already' : `${had} already`} here` : ''}. Copy the link into a project to use it.` });
      if (done.length === 1) set('open', `portfolio/${done[0].name}`); else if (done.length) setParams({ show: 'unused' }, { replace: true });
    },
  });
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const get = (k: string) => params.get(k) ?? '';
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    if (k !== 'open') setCount(PAGE);
    setParams(next, { replace: true });
  };
  const needle = get('q').trim().toLowerCase();
  const show = get('show');
  const inScope = all.filter((a) => (!get('group') || a.group === get('group')) && (!get('type') || a.type === get('type'))
    && (!needle || `${a.name} ${a.source ?? ''} ${a.title ?? ''} ${a.uses.map((u) => u.title).join(' ')} ${a.site ? 'website' : ''}`.toLowerCase().includes(needle)));
  const shown = inScope.filter((a) => (show === 'unused' ? a.unused : show ? a.access === show : true));
  if (get('sort') !== 'name') shown.sort((a, b) => b.bytes - a.bytes); else shown.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const total = (list: Asset[]) => size(list.reduce((n, a) => n + a.bytes, 0));
  const pick = (k: string) => () => set('show', show === k ? null : k);
  const open = all.find((a) => `${a.group}/${a.name}` === get('open'));
  const card = (k: string, label: string, icon: Icon, color?: string) => {
    const list = inScope.filter((a) => (k === 'unused' ? a.unused : a.access === k));
    return <StatCard icon={icon} label={label} value={list.length} detail={list.length ? total(list) : 'none'} color={color} onClick={pick(k)} active={show === k} />;
  };
  return (
    <Stack pos="relative" mih="70vh"
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver(false); if (!open && !upload.isPending) upload.mutate(Array.from(e.dataTransfer.files)); } }}>
      {over && !open && <Overlay radius="md" backgroundOpacity={0.75} center><Text fw={600} c="white">Drop to add to the portfolio files</Text></Overlay>}
      <PageHeader title="Assets" description="Every picture, animation, 3D file and PDF the hub stores, and what uses it. Uploads go to the portfolio media; wardrobe and vehicle files are changed on their own pages."
        actions={<FileButton multiple accept={ACCEPT} onChange={(f) => f.length && upload.mutate(f)}>{(props) => <Button {...props} loading={upload.isPending} leftSection={<IconUpload size={18} />}>Upload</Button>}</FileButton>} />
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      {!q.data ? !q.error && <Skeleton h={300} /> : <>
        <SimpleGrid cols={{ base: 2, md: 4 }}>
          <StatCard icon={IconPhoto} label="Files" value={inScope.length} detail={total(inScope)} onClick={() => set('show', null)} active={!show} />
          {card('public', 'Public', IconWorld, 'teal')}
          {card('hidden', 'Hidden', IconEyeOff, 'orange')}
          {card('unused', 'Unused', IconUnlink, 'red')}
        </SimpleGrid>
        <Group gap="sm" align="flex-end">
          <TextInput style={{ flex: '1 1 220px' }} aria-label="Search files" placeholder="Search by project, item or file name" leftSection={<IconSearch size={16} />} value={get('q')} onChange={(e) => set('q', e.currentTarget.value)} />
          <Select style={{ flex: '0 1 210px' }} aria-label="Where it is kept" placeholder="All places" clearable value={get('group') || null} onChange={(v) => set('group', v)} data={Object.entries(GROUPS).filter(([k]) => all.some((a) => a.group === k)).map(([value, label]) => ({ value, label }))} />
          <Select style={{ flex: '0 1 140px' }} aria-label="Type" placeholder="All types" clearable value={get('type') || null} onChange={(v) => set('type', v)} data={Object.entries(TYPES).map(([value, label]) => ({ value, label }))} />
          <Select style={{ flex: '0 1 140px' }} aria-label="Sort" allowDeselect={false} value={get('sort') || 'size'} onChange={(v) => set('sort', v === 'size' ? null : v)} data={[{ value: 'size', label: 'Largest first' }, { value: 'name', label: 'By name' }]} />
        </Group>
        {!shown.length ? <EmptyState>{show === 'unused' ? 'Every file here is used by something.' : 'No file matches.'}</EmptyState> : (
          <SimpleGrid cols={{ base: 2, sm: 3, md: 4, xl: 6 }} spacing="sm">
            {shown.slice(0, count).map((a) => <AssetCard key={`${a.group}/${a.name}`} a={a} onOpen={() => set('open', `${a.group}/${a.name}`)} />)}
          </SimpleGrid>
        )}
        {shown.length > count && <Center><Button variant="default" onClick={() => setCount(count + PAGE)}>Show more ({shown.length - count} left)</Button></Center>}
      </>}
      {open && <AssetDetail a={open} onClose={() => set('open', null)} onMoved={(name) => set('open', name && `portfolio/${name}`)} />}
    </Stack>
  );
}
