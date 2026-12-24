import { Alert, Anchor, Badge, Box, Button, Card, Center, CopyButton, Group, Image, Loader, Select, SimpleGrid, Skeleton, Stack, Table, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconCheck, IconCube, IconDownload, IconEyeOff, IconFileTypePdf, IconFileUnknown, IconLink, IconPhoto, IconSearch, IconUnlink, IconWorld, type Icon } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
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
  access: 'public' | 'hidden' | 'private'; uses: Use[]; unused: boolean; site?: boolean; url?: string; source?: string;
}

const GROUPS: Record<string, string> = {
  portfolio: 'Portfolio media', 'portfolio-img': 'Portfolio folder: images', 'portfolio-pdf': 'Portfolio folder: PDFs',
  wardrobe: 'Wardrobe photos', 'vehicle-photos': 'Vehicle photos', 'vehicle-models': 'Vehicle 3D models',
};
const TYPES = { picture: 'Picture', animation: 'Animation', '3d': '3D file', pdf: 'PDF' };
const ACCESS = {
  public: { label: 'Public', color: 'teal', why: 'Anyone with the link can open it.' },
  hidden: { label: 'Hidden', color: 'orange', why: 'No published project uses it, so the public link answers "not found".' },
  private: { label: 'Private', color: 'gray', why: 'Only this dashboard can open it.' },
};
const PAGE = 48;
const size = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fileUrl = (a: Asset, thumb = false) => `/admin/api/assets/file?group=${a.group}&name=${encodeURIComponent(a.name)}${thumb ? '&thumb=1' : ''}`;
const nameOf = (a: Asset) => a.uses[0]?.title ?? (a.site ? 'Website itself' : 'Not used');
const useful = (a: Asset) => (a.type === 'picture' || a.type === 'animation');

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
          <Badge size="xs" variant="light" color={a.unused ? 'red' : ACCESS[a.access].color} style={{ flexShrink: 0 }}>{a.unused ? 'Unused' : ACCESS[a.access].label}</Badge>
        </Group>
      </Stack>
    </Card></UnstyledButton>
  );
}

function AssetDetail({ a, onClose }: { a: Asset; onClose: () => void }) {
  return (
    <DetailModal title={nameOf(a)} onClose={onClose} size="min(900px, 94vw)">
      <Stack>
        <Box h={a.name.endsWith('.glb') ? 420 : { base: 260, sm: 420 }} style={{ background: 'var(--mantine-color-default-hover)', borderRadius: 'var(--mantine-radius-md)', overflow: 'hidden' }}>
          {useful(a) ? <Image src={fileUrl(a)} alt={nameOf(a)} h="100%" w="100%" fit="contain" />
            : a.name.endsWith('.glb') ? <Suspense fallback={<Center h="100%"><Loader /></Center>}><ModelView src={fileUrl(a)} label={nameOf(a)} height={420} /></Suspense>
              : <Preview a={a} />}
        </Box>
        <Group gap="xs">
          {a.url && a.access === 'public' && <CopyButton value={a.url}>{({ copied, copy }) => <Button size="xs" leftSection={copied ? <IconCheck size={16} /> : <IconLink size={16} />} onClick={copy}>{copied ? 'Copied' : 'Copy public link'}</Button>}</CopyButton>}
          <Button size="xs" variant="default" component="a" href={fileUrl(a)} download={a.name.split('/').pop()} leftSection={<IconDownload size={16} />}>Download</Button>
        </Group>
        <Table withRowBorders={false} verticalSpacing={4}>
          <Table.Tbody>
            <Table.Tr><Table.Td w={90} valign="top"><Text size="sm" c="dimmed">Used by</Text></Table.Td><Table.Td>
              {a.uses.length ? <Stack gap={2}>{a.uses.map((u) => (
                <Group key={`${u.domain}:${u.id}`} gap="xs"><Anchor size="sm" component={Link} to={recordPath(u.domain, u.id, { title: u.title })}>{u.title}</Anchor>{u.published === false && <Badge size="xs" variant="light" color="gray">Not published</Badge>}</Group>
              ))}</Stack> : <Text size="sm">{a.site ? 'The website itself' : 'Nothing'}</Text>}
            </Table.Td></Table.Tr>
            <Table.Tr><Table.Td><Text size="sm" c="dimmed">Access</Text></Table.Td><Table.Td><Text size="sm"><b>{ACCESS[a.access].label}.</b> {ACCESS[a.access].why}</Text></Table.Td></Table.Tr>
            <Table.Tr><Table.Td><Text size="sm" c="dimmed">Kept in</Text></Table.Td><Table.Td><Text size="sm">{GROUPS[a.group]} · {TYPES[a.type]}, {size(a.bytes)}</Text></Table.Td></Table.Tr>
            {a.source && <Table.Tr><Table.Td><Text size="sm" c="dimmed">Came from</Text></Table.Td><Table.Td><Text size="sm">{a.source}{a.added ? `, ${when(a.added)}` : ''}</Text></Table.Td></Table.Tr>}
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
    && (!needle || `${a.name} ${a.source ?? ''} ${a.uses.map((u) => u.title).join(' ')} ${a.site ? 'website' : ''}`.toLowerCase().includes(needle)));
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
    <Stack>
      <PageHeader title="Assets" description="Every picture, animation, 3D file and PDF the hub stores, and what uses it. Wardrobe and vehicle files are changed on their own pages." />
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
      {open && <AssetDetail a={open} onClose={() => set('open', null)} />}
    </Stack>
  );
}
