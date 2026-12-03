import { Alert, Anchor, Badge, Button, Card, Chip, Group, SegmentedControl, SimpleGrid, Skeleton, Stack, Switch, Text, TextInput, useMantineTheme, useComputedColorScheme } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DOMAIN_WORD, Linked, recordHref, searchRecords } from '../components/notes';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';

interface GNode { key: string; domain: string; id: string; title: string; degree?: number; x?: number; y?: number }
interface GEdge { id: number; from: string; to: string; rel?: string }
interface GraphData { nodes: GNode[]; edges: GEdge[]; center?: string; truncated?: boolean; leftOut?: number; hiddenEpisodes?: number }
interface Rec { domain: string; id: string; title: string; degree?: number; date?: string | null }

const HUES = ['blue', 'teal', 'grape', 'orange', 'cyan', 'pink', 'lime', 'indigo', 'red', 'yellow', 'violet', 'green', 'gray'];
const DOMAINS = ['entities', 'notes', 'projects', 'papers', 'machines', 'trips', 'flights', 'places', 'deadlines', 'preferences', 'digests', 'lifelog', 'portfolio'];
const hue = (d: string) => HUES[Math.max(0, DOMAINS.indexOf(d)) % HUES.length];
const word = (d: string) => DOMAIN_WORD[d] ?? d;

export function Graph() {
  const [params, setParams] = useSearchParams();
  const d = params.get('d');
  const i = params.get('i');
  const local = !!(d && i);
  const depth = params.get('depth') === '2' ? '2' : '1';
  const episodes = params.get('episodes') === '1';
  const hidden = (params.get('hide') ?? '').split(',').filter(Boolean);
  const unlinkedOf = params.get('u') ?? '';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next);
  };
  const [selected, setSelected] = useState('');
  const [q, setQ] = useState('');
  const theme = useMantineTheme();
  const scheme = useComputedColorScheme('light');
  const { ref, width } = useElementSize();

  // The 'links' prefix makes adding or removing a link in the card redraw the picture.
  const graph = useQuery({
    queryKey: ['links', 'graph', d, i, depth, episodes],
    queryFn: () => api<GraphData>(local ? `/graph?domain=${encodeURIComponent(d!)}&id=${encodeURIComponent(i!)}&depth=${depth}${episodes ? '&episodes=1' : ''}` : `/graph/overview${episodes ? '?episodes=1' : ''}`),
  });
  const hubs = useQuery({ queryKey: ['links', 'hubs'], queryFn: () => api<{ hubs: Rec[] }>('/graph/hubs?limit=12'), enabled: !local });
  const unlinked = useQuery({ queryKey: ['links', 'unlinked', unlinkedOf], queryFn: () => api<{ counts: Record<string, { total: number; unlinked: number }>; records: Rec[] }>(`/graph/unlinked${unlinkedOf ? `?domain=${encodeURIComponent(unlinkedOf)}&limit=50` : ''}`), enabled: !local });
  const found = useQuery({ queryKey: ['search', 'graph', q.trim()], queryFn: () => searchRecords(q.trim()), enabled: q.trim().length >= 2 });

  const data = useMemo(() => {
    const off = new Set((params.get('hide') ?? '').split(',').filter(Boolean));
    const nodes = (graph.data?.nodes ?? []).filter((n) => !off.has(n.domain) || n.key === graph.data?.center).map((n) => ({ ...n }));
    const keys = new Set(nodes.map((n) => n.key));
    const links = (graph.data?.edges ?? []).filter((e) => keys.has(e.from) && keys.has(e.to)).map((e) => ({ source: e.from, target: e.to, rel: e.rel }));
    return { nodes, links };
  }, [graph.data, params.get('hide')]); // eslint-disable-line react-hooks/exhaustive-deps

  const present = [...new Set((graph.data?.nodes ?? []).map((n) => n.domain))].sort();
  const pick = graph.data?.nodes.find((n) => n.key === (selected || graph.data?.center));
  const color = (domain: string) => theme.colors[hue(domain)][5];
  const open = (r: { domain: string; id: string | number }) => { setSelected(''); setQ(''); set({ d: r.domain, i: String(r.id), u: '' }); };
  const row = (r: Rec, detail: string) => (
    <Group key={`${r.domain}:${r.id}`} gap="xs" wrap="nowrap">
      <Badge variant="light" color={hue(r.domain)}>{word(r.domain)}</Badge>
      <Anchor component="button" type="button" size="sm" truncate onClick={() => open(r)}>{r.title}</Anchor>
      <Text size="xs" c="dimmed">{detail}</Text>
    </Group>
  );

  return (
    <>
      <PageHeader title="Graph" description="How your records connect." actions={local ? <Button variant="default" onClick={() => { setSelected(''); set({ d: '', i: '', depth: '' }); }}>Whole graph</Button> : undefined} />
      <Stack>
        <Group>
          <TextInput aria-label="Find a record" placeholder="Find a record" leftSection={<IconSearch size={16} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} />
          {local && <SegmentedControl size="xs" value={depth} onChange={(v) => set({ depth: v === '2' ? v : '' })} data={[{ value: '1', label: '1 hop' }, { value: '2', label: '2 hops' }]} />}
          <Switch label="Show log episodes" checked={episodes} onChange={(e) => set({ episodes: e.currentTarget.checked ? '1' : '' })} />
        </Group>
        {!!found.data?.length && q.trim().length >= 2 && <Card withBorder><Stack gap={4}>{found.data.map((r) => row({ ...r, id: String(r.id) }, r.date ?? ''))}</Stack></Card>}
        <Group gap={6}>
          {present.map((x) => (
            <Chip key={x} size="xs" color={hue(x)} checked={!hidden.includes(x)} onChange={(on) => set({ hide: (on ? hidden.filter((h) => h !== x) : [...hidden, x]).join(',') })}>{word(x)}</Chip>
          ))}
        </Group>
        {graph.error && <Alert color="red">{(graph.error as Error).message}</Alert>}
        {graph.isLoading && <Skeleton h={520} />}
        {graph.data && !graph.data.nodes.length && <EmptyState>No links yet. Link records from their pages and the whole picture shows up here.</EmptyState>}
        <Card withBorder p={0} ref={ref} style={{ overflow: 'hidden', display: data.nodes.length ? undefined : 'none' }}>
          {width > 0 && (
            <ForceGraph2D width={width} height={520} graphData={data} nodeId="key" nodeRelSize={4}
              nodeVal={(n) => 1 + Math.min((n as GNode).degree ?? 0, 20) / 3}
              nodeLabel={() => ''}
              linkColor={() => (scheme === 'dark' ? theme.colors.dark[3] : theme.colors.gray[4])}
              onNodeClick={(n) => setSelected((n as GNode).key)}
              onBackgroundClick={() => setSelected('')}
              nodeCanvasObject={(raw, ctx, scale) => {
                const n = raw as GNode;
                const r = 4 * Math.sqrt(1 + Math.min(n.degree ?? 0, 20) / 3);
                ctx.beginPath(); ctx.arc(n.x!, n.y!, r, 0, 2 * Math.PI); ctx.fillStyle = color(n.domain); ctx.fill();
                if (n.key === pick?.key) { ctx.lineWidth = 2 / scale; ctx.strokeStyle = theme.colors.yellow[6]; ctx.stroke(); }
                if (scale > 1.4 || n.key === pick?.key || data.nodes.length <= 30) {
                  ctx.font = `${11 / scale}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
                  ctx.fillStyle = scheme === 'dark' ? theme.colors.gray[3] : theme.colors.dark[6];
                  ctx.fillText(n.title.length > 32 ? `${n.title.slice(0, 31)}…` : n.title, n.x!, n.y! + r + 1);
                }
              }} />
          )}
        </Card>
        {graph.data?.truncated && <Text size="sm" c="dimmed">Showing the first {graph.data.nodes.length} records.</Text>}
        {!!graph.data?.leftOut && <Text size="sm" c="dimmed">{graph.data.leftOut} less connected record(s) left out.</Text>}
        {pick && (
          <SectionCard title={pick.title} description={`${word(pick.domain)}, ${pick.degree ?? 0} link(s)`} h="auto" action={
            <Group gap={4}>
              <Button size="compact-sm" variant="light" component="a" href={recordHref(pick.domain, pick.id)}>Open record</Button>
              {pick.key !== graph.data?.center && <Button size="compact-sm" variant="default" onClick={() => open(pick)}>Focus</Button>}
            </Group>
          }>
            {/^\d+$/.test(String(pick.id)) ? <Linked domain={pick.domain} id={Number(pick.id)} /> : <Text size="sm" c="dimmed">Open the record to edit its links.</Text>}
          </SectionCard>
        )}
        {local && !!data.nodes.length && <SectionCard title="In this picture" h="auto"><Stack gap={4}>{data.nodes.filter((n) => n.key !== graph.data?.center).map((n) => row(n, `${n.degree ?? 0} link(s)`))}</Stack></SectionCard>}
        {!local && (
          <SimpleGrid cols={{ base: 1, md: 2 }}>
            <SectionCard title="Most connected" h="auto"><Stack gap={4}>{hubs.data?.hubs.map((r) => row(r, `${r.degree ?? 0} link(s)`))}</Stack></SectionCard>
            <SectionCard title="Not linked yet" h="auto">
              <Stack gap={4}>
                <Group gap={4}>
                  {Object.entries(unlinked.data?.counts ?? {}).map(([name, c]) => (
                    <Button key={name} size="compact-xs" variant={unlinkedOf === name ? 'filled' : 'default'} onClick={() => set({ u: unlinkedOf === name ? '' : name })}>{word(name)} {c.unlinked}</Button>
                  ))}
                </Group>
                {unlinkedOf && unlinked.data?.records.map((r) => row(r, r.date ?? ''))}
              </Stack>
            </SectionCard>
          </SimpleGrid>
        )}
      </Stack>
    </>
  );
}
