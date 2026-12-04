import { Alert, Anchor, Badge, Button, Card, Chip, Group, Popover, SegmentedControl, SimpleGrid, Skeleton, Stack, Switch, Text, TextInput, useMantineTheme, useComputedColorScheme } from '@mantine/core';
import { useElementSize, useLocalStorage } from '@mantine/hooks';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph2D, { ForceGraphMethods } from 'react-force-graph-2d';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DOMAIN_WORD, Linked, recordHref, searchRecords } from '../components/notes';
import { useAct } from '../components/records';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { GraphLinkModal, LinkEnd } from './GraphLinkModal';
import { GraphTimeline, linkExists, shownAt, TMode, validDay } from './GraphTimeline';

interface GNode { key: string; domain: string; id: string; title: string; degree?: number; t?: string | null; x?: number; y?: number; fx?: number; fy?: number }
interface GEdge { id: number; from: string; to: string; rel?: string; note?: string; created_at?: string | null }
type GLink = GEdge & { source: string | GNode; target: string | GNode };
const SETTINGS = { arrows: false, linkLabels: false };
const radius = (n: GNode) => 4 * Math.sqrt(1 + Math.min(n.degree ?? 0, 20) / 3);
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

  // Positions survive a reload of the links; hiding things only changes visibility, so nothing moves.
  const placed = useRef(new Map<string, GNode>());
  const data = useMemo(() => {
    const nodes = (graph.data?.nodes ?? []).map((n) => {
      const old = placed.current.get(n.key);
      const next: GNode = old ? { ...old, ...n } : { ...n };
      placed.current.set(n.key, next);
      return next;
    });
    const links: GLink[] = (graph.data?.edges ?? []).map((e) => ({ ...e, source: e.from, target: e.to }));
    return { nodes, links };
  }, [graph.data]);

  const hiddenRel = (params.get('hiderel') ?? '').split(',').filter(Boolean);
  const atParam = params.get('at') ?? '';
  const at = validDay(atParam) ? atParam : '';
  const [timeline, setTimeline] = useState(!!at);
  const [mode, setMode] = useState<TMode>('records');
  const [undated, setUndated] = useState(false);
  const timed = shownAt(graph.data?.nodes ?? [], graph.data?.edges ?? [], at, mode, undated, graph.data?.center);
  const visible = new Set((graph.data?.nodes ?? []).filter((n) => n.key === graph.data?.center || (!hidden.includes(n.domain) && (!timed || timed.has(n.key)))).map((n) => n.key));
  const linkShown = (e: GEdge) => visible.has(e.from) && visible.has(e.to) && !hiddenRel.includes(e.rel ?? '') && (!at || mode !== 'links' || linkExists(e, at));
  const rels = [...new Set((graph.data?.edges ?? []).map((e) => e.rel ?? '').filter(Boolean))].sort();
  const noDate = (graph.data?.nodes ?? []).filter((n) => !n.t);

  const [editing, setEditing] = useState(false);
  const [linkFrom, setLinkFrom] = useState('');
  const [linking, setLinking] = useState<{ from: LinkEnd; to?: LinkEnd } | null>(null);
  const [edgeId, setEdgeId] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const act = useAct('links');
  const edge = graph.data?.edges.find((e) => e.id === edgeId);
  const nodeOf = (key: string) => graph.data?.nodes.find((n) => n.key === key);
  const endOf = (key: string): LinkEnd => { const n = nodeOf(key)!; return { domain: n.domain, id: String(n.id), title: n.title }; };
  const stopEditing = () => { setEditing(false); setLinkFrom(''); setConfirm(false); };
  const toggleEditing = () => (editing ? stopEditing() : setEditing(true));
  const toggleTimeline = () => { setTimeline(!timeline); if (timeline) set({ at: '' }); };
  const removeEdge = async () => {
    const ok = await act(() => api(`/links/${edgeId}`, { method: 'DELETE', body: JSON.stringify({ confirm: true }) }), 'Link removed');
    if (ok) { setEdgeId(null); setConfirm(false); }
  };

  const fg = useRef<ForceGraphMethods<any, any>>();
  const drag = useRef<{ key: string; x: number; y: number } | null>(null);
  const [settings, setSettings] = useLocalStorage({ key: 'hub-graph-ui', defaultValue: SETTINGS });
  const animate = () => { for (const n of data.nodes) { n.fx = undefined; n.fy = undefined; } fg.current?.d3ReheatSimulation(); };
  const reset = () => { setSettings(SETTINGS); set({ hide: '', hiderel: '' }); animate(); fg.current?.zoomToFit(400, 40); };

  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const matches = new Set(needle ? data.nodes.filter((n) => visible.has(n.key) && n.title.toLowerCase().includes(needle)).map((n) => n.key) : []);
  const zoomToMatches = () => {
    const hits = data.nodes.filter((n) => matches.has(n.key));
    if (hits.length === 1) { fg.current?.centerAt(hits[0].x, hits[0].y, 400); fg.current?.zoom(2.4, 400); }
    else if (hits.length) fg.current?.zoomToFit(400, 60, (n) => matches.has((n as GNode).key));
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const t = e.target as HTMLElement | null;
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || linking) return;
    if (t?.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    const k = e.key.toLowerCase();
    if (k === 'e') { e.preventDefault(); toggleEditing(); }
    else if (k === 't') { e.preventDefault(); toggleTimeline(); }
    else if (k === 'escape') { if (linkFrom) setLinkFrom(''); else { setSelected(''); setEdgeId(null); } }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const present = [...new Set((graph.data?.nodes ?? []).map((n) => n.domain))].sort();
  const pick = graph.data?.nodes.find((n) => n.key === (selected || graph.data?.center));
  const color = (domain: string) => theme.colors[hue(domain)][5];
  const open = (r: { domain: string; id: string | number }) => { setSelected(''); setQ(''); setEdgeId(null); setLinkFrom(''); set({ d: r.domain, i: String(r.id), u: '' }); };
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
          <TextInput aria-label="Search records in the graph" placeholder="Search in the picture" value={find} onChange={(e) => setFind(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') zoomToMatches(); }} />
          {needle && <Text size="xs" c="dimmed">{matches.size} match(es)</Text>}
          <Button size="xs" variant={editing ? 'filled' : 'default'} aria-pressed={editing} onClick={toggleEditing}>Edit links (E)</Button>
          <Button size="xs" variant={timeline ? 'filled' : 'default'} aria-pressed={timeline} onClick={toggleTimeline}>Timeline (T)</Button>
          <Popover width={240} position="bottom-end" withArrow>
            <Popover.Target><Button size="xs" variant="default">Settings</Button></Popover.Target>
            <Popover.Dropdown>
              <Stack gap="xs">
                <Switch label="Arrows" checked={settings.arrows} onChange={(e) => setSettings({ ...settings, arrows: e.currentTarget.checked })} />
                <Switch label="Link labels" checked={settings.linkLabels} onChange={(e) => setSettings({ ...settings, linkLabels: e.currentTarget.checked })} />
                <Button size="compact-sm" variant="light" onClick={animate}>Animate</Button>
                <Button size="compact-sm" variant="default" onClick={reset}>Reset</Button>
              </Stack>
            </Popover.Dropdown>
          </Popover>
        </Group>
        {editing && (
          <Alert color="yellow" title="Editing links">
            <Group justify="space-between">
              <Text size="sm">{linkFrom ? `Linking from “${nodeOf(linkFrom)?.title ?? ''}”. Pick the other record. Esc cancels.` : 'Drag one record onto another to link them, or click a link to remove it.'}</Text>
              <Group gap={4}>
                {linkFrom && <Button size="compact-xs" variant="default" onClick={() => setLinkFrom('')}>Cancel</Button>}
                <Button size="compact-xs" onClick={stopEditing}>Done</Button>
              </Group>
            </Group>
          </Alert>
        )}
        {!!found.data?.length && q.trim().length >= 2 && <Card withBorder><Stack gap={4}>{found.data.map((r) => row({ ...r, id: String(r.id) }, r.date ?? ''))}</Stack></Card>}
        <Group gap={6}>
          {present.map((x) => (
            <Chip key={x} size="xs" color={hue(x)} checked={!hidden.includes(x)} onChange={(on) => set({ hide: (on ? hidden.filter((h) => h !== x) : [...hidden, x]).join(',') })}>{word(x)}</Chip>
          ))}
        </Group>
        {!!rels.length && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">Relations</Text>
            {rels.map((r) => (
              <Chip key={r} size="xs" variant="outline" checked={!hiddenRel.includes(r)} onChange={(on) => set({ hiderel: (on ? hiddenRel.filter((h) => h !== r) : [...hiddenRel, r]).join(',') })}>{r}</Chip>
            ))}
          </Group>
        )}
        {graph.error && <Alert color="red">{(graph.error as Error).message}</Alert>}
        {graph.isLoading && <Skeleton h={520} />}
        {graph.data && !graph.data.nodes.length && <EmptyState>No links yet. Link records from their pages and the whole picture shows up here.</EmptyState>}
        <Card withBorder p={0} ref={ref} style={{ overflow: 'hidden', display: data.nodes.length ? undefined : 'none' }}>
          {width > 0 && (
            <ForceGraph2D ref={fg} width={width} height={520} graphData={data} nodeId="key" nodeRelSize={4}
              nodeVisibility={(n) => visible.has((n as GNode).key)}
              linkVisibility={(l) => linkShown(l as unknown as GLink)}
              linkDirectionalArrowLength={settings.arrows ? 4 : 0} linkDirectionalArrowRelPos={1}
              linkWidth={(l) => ((l as unknown as GLink).id === edgeId ? 3 : 1)}
              linkCanvasObjectMode={() => 'after'}
              linkCanvasObject={(raw, ctx, scale) => {
                const l = raw as unknown as GLink;
                const a = l.source as GNode; const b = l.target as GNode;
                if (!settings.linkLabels || !l.rel || typeof a !== 'object' || typeof b !== 'object') return;
                ctx.font = `${9 / scale}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillStyle = scheme === 'dark' ? theme.colors.gray[5] : theme.colors.gray[7];
                ctx.fillText(l.rel, (a.x! + b.x!) / 2, (a.y! + b.y!) / 2);
              }}
              onLinkClick={(l) => { setEdgeId((l as unknown as GLink).id); setConfirm(false); setSelected(''); }}
              onNodeDrag={(raw, move) => {
                const n = raw as GNode;
                if (drag.current?.key !== n.key) drag.current = { key: n.key, x: n.x! - move.x, y: n.y! - move.y };
              }}
              onNodeDragEnd={(raw) => {
                const n = raw as GNode;
                const start = drag.current;
                drag.current = null;
                // While editing, dropping a record on another links them and puts it back; otherwise the drag just moves it.
                const onto = editing ? data.nodes.find((m) => m.key !== n.key && visible.has(m.key) && Math.hypot(m.x! - n.x!, m.y! - n.y!) <= radius(m) + radius(n)) : undefined;
                if (onto && start) { n.x = start.x; n.y = start.y; setLinking({ from: endOf(n.key), to: endOf(onto.key) }); }
                n.fx = n.x; n.fy = n.y;
              }}
              nodeVal={(n) => 1 + Math.min((n as GNode).degree ?? 0, 20) / 3}
              nodeLabel={() => ''}
              linkColor={(l) => ((l as unknown as GLink).id === edgeId ? theme.colors.yellow[6] : scheme === 'dark' ? theme.colors.dark[3] : theme.colors.gray[4])}
              onNodeClick={(n) => {
                const key = (n as GNode).key;
                setEdgeId(null);
                if (editing && linkFrom && linkFrom !== key) { setLinking({ from: endOf(linkFrom), to: endOf(key) }); setLinkFrom(''); return; }
                setSelected(key);
              }}
              onBackgroundClick={() => { setSelected(''); setEdgeId(null); }}
              nodeCanvasObject={(raw, ctx, scale) => {
                const n = raw as GNode;
                const r = radius(n);
                ctx.globalAlpha = needle && !matches.has(n.key) ? 0.2 : 1;
                ctx.beginPath(); ctx.arc(n.x!, n.y!, r, 0, 2 * Math.PI); ctx.fillStyle = color(n.domain); ctx.fill();
                if (n.key === pick?.key) { ctx.lineWidth = 2 / scale; ctx.strokeStyle = theme.colors.yellow[6]; ctx.stroke(); }
                if (scale > 1.4 || n.key === pick?.key || matches.has(n.key) || data.nodes.length <= 30) {
                  ctx.font = `${11 / scale}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
                  ctx.fillStyle = scheme === 'dark' ? theme.colors.gray[3] : theme.colors.dark[6];
                  ctx.fillText(n.title.length > 32 ? `${n.title.slice(0, 31)}…` : n.title, n.x!, n.y! + r + 1);
                }
                ctx.globalAlpha = 1;
              }} />
          )}
        </Card>
        {timeline && graph.data && (
          <GraphTimeline nodes={graph.data.nodes} edges={graph.data.edges} at={at} mode={mode} undated={undated} shownCount={visible.size}
            onAt={(v) => set({ at: v })} onMode={setMode} onUndated={setUndated} onClose={toggleTimeline} />
        )}
        {timeline && !!noDate.length && (
          <SectionCard title={`Undated records (${noDate.length})`} h="auto"><Stack gap={4}>{noDate.map((n) => row(n, `${n.degree ?? 0} link(s)`))}</Stack></SectionCard>
        )}
        {edge && (
          <SectionCard title="Selected link" description={`${nodeOf(edge.from)?.title} —${edge.rel}→ ${nodeOf(edge.to)?.title}`} h="auto" action={
            <Button size="compact-sm" variant="default" onClick={() => setEdgeId(null)}>Close</Button>
          }>
            <Stack gap={4}>
              {[edge.from, edge.to].map((k) => { const n = nodeOf(k); return n ? row(n, '') : null; })}
              {edge.note && <Text size="sm">{edge.note}</Text>}
              {!editing ? <Text size="xs" c="dimmed">Turn on Edit links to remove it.</Text> : confirm ? (
                <Group gap={4}>
                  <Text size="sm">Remove this link? It cannot be undone.</Text>
                  <Button size="compact-sm" color="red" onClick={removeEdge}>Remove</Button>
                  <Button size="compact-sm" variant="default" onClick={() => setConfirm(false)}>Keep</Button>
                </Group>
              ) : <Group><Button size="compact-sm" variant="light" color="red" onClick={() => setConfirm(true)}>Remove link</Button></Group>}
            </Stack>
          </SectionCard>
        )}
        {linking && <GraphLinkModal from={linking.from} to={linking.to} onClose={() => setLinking(null)} />}
        {graph.data?.truncated && <Text size="sm" c="dimmed">Showing the first {graph.data.nodes.length} records.</Text>}
        {!!graph.data?.leftOut && <Text size="sm" c="dimmed">{graph.data.leftOut} less connected record(s) left out.</Text>}
        {pick && (
          <SectionCard title={pick.title} description={`${word(pick.domain)}, ${pick.degree ?? 0} link(s)`} h="auto" action={
            <Group gap={4}>
              <Button size="compact-sm" variant="light" component="a" href={recordHref(pick.domain, pick.id)}>Open record</Button>
              {editing && <Button size="compact-sm" variant="default" onClick={() => setLinkFrom(pick.key)}>Link from here</Button>}
              {pick.key !== graph.data?.center && <Button size="compact-sm" variant="default" onClick={() => open(pick)}>Focus</Button>}
            </Group>
          }>
            {/^\d+$/.test(String(pick.id)) ? <Linked domain={pick.domain} id={Number(pick.id)} /> : <Text size="sm" c="dimmed">Open the record to edit its links.</Text>}
          </SectionCard>
        )}
        {local && !!data.nodes.length && <SectionCard title="In this picture" h="auto"><Stack gap={4}>{data.nodes.filter((n) => n.key !== graph.data?.center && visible.has(n.key)).map((n) => row(n, `${n.degree ?? 0} link(s)`))}</Stack></SectionCard>}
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
                {unlinkedOf && unlinked.data?.records.map((r) => (
                  <Group key={`${r.domain}:${r.id}`} justify="space-between" wrap="nowrap">
                    {row(r, r.date ?? '')}
                    <Button size="compact-xs" variant="light" aria-label={`Link ${r.title}`} onClick={() => setLinking({ from: { domain: r.domain, id: String(r.id), title: r.title } })}>Link</Button>
                  </Group>
                ))}
              </Stack>
            </SectionCard>
          </SimpleGrid>
        )}
      </Stack>
    </>
  );
}
