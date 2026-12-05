// The Graph's timeline: "show everything up to this day". Records follow their own date (`t`), Links the day a link was recorded.
import { ActionIcon, Button, Card, Group, NativeSelect, SegmentedControl, Slider, Switch, Text } from '@mantine/core';
import { IconPlayerPause, IconPlayerPlay, IconPlayerSkipBack, IconPlayerSkipForward, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';

export interface TNode { key: string; t?: string | null }
export interface TEdge { from: string; to: string; created_at?: string | null }
export type TMode = 'records' | 'links';

const DAY = 86400000;
const dayNum = (s: string) => Math.round(Date.parse(`${s}T00:00:00Z`) / DAY);
const dayStr = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
export const validDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`)) && dayStr(dayNum(s)) === s;
const linkDay = (e: TEdge) => (e.created_at ? e.created_at.slice(0, 10) : null);
export const linkExists = (e: TEdge, at: string) => !linkDay(e) || linkDay(e)! <= at;

// The keys shown at `at`, or null for everything. Undated records come in next to a dated one that is shown, unless asked for.
export function shownAt(nodes: TNode[], edges: TEdge[], at: string, mode: TMode, undated: boolean, center?: string): Set<string> | null {
  if (!at) return null;
  const shown = new Set<string>(center ? [center] : []);
  if (mode === 'links') {
    for (const e of edges) if (linkExists(e, at)) { shown.add(e.from); shown.add(e.to); }
    return shown;
  }
  for (const n of nodes) if (n.t ? n.t <= at : undated) shown.add(n.key);
  if (!undated) {
    const by = new Map(nodes.map((n) => [n.key, n]));
    const dated = new Set(shown);
    for (const e of edges) {
      const a = by.get(e.from); const b = by.get(e.to);
      if (!a || !b) continue;
      if (!a.t && b.t && dated.has(e.to)) shown.add(e.from);
      if (!b.t && a.t && dated.has(e.from)) shown.add(e.to);
    }
  }
  return shown;
}

interface Props {
  nodes: TNode[]; edges: TEdge[]; at: string; mode: TMode; undated: boolean; shownCount: number;
  onAt: (at: string) => void; onMode: (m: TMode) => void; onUndated: (v: boolean) => void; onClose: () => void;
}

export function GraphTimeline({ nodes, edges, at, mode, undated, shownCount, onAt, onMode, onUndated, onClose }: Props) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const days = [...new Set((mode === 'links' ? edges.map(linkDay) : nodes.map((n) => n.t)).filter((d): d is string => !!d && validDay(d)))].sort();
  const now = new Date();
  const today = dayStr(Math.floor((now.getTime() - now.getTimezoneOffset() * 60000) / DAY));
  const min = days[0];
  const end = [days[days.length - 1] ?? today, today].sort()[1];
  const total = min ? dayNum(end) - dayNum(min) : 0;
  const value = at && min ? Math.min(Math.max(dayNum(at) - dayNum(min), 0), total) : total;
  const go = (v: number) => onAt(!min || v >= total ? '' : dayStr(dayNum(min) + v));

  // The whole span takes about 12 s at 1x.
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      const next = value + Math.max(1, Math.round((total / 48) * speed));
      if (next >= total) setPlaying(false);
      go(next);
    }, 250);
    return () => clearTimeout(timer);
  }, [playing, value, speed]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = (dir: 1 | -1) => {
    setPlaying(false);
    const next = dir > 0 ? (at ? days.find((d) => d > at) : undefined) : [...days].reverse().find((d) => d < (at || end));
    if (next) onAt(next >= end ? '' : next); else if (dir > 0) onAt('');
  };
  const play = () => { if (!playing && !at && min) onAt(min); setPlaying(!playing); };

  // Space plays or pauses, unless a control or a field has the focus (it has its own use for the key).
  const space = useRef<() => void>(() => {});
  space.current = () => { if (total) play(); };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, button, a, summary, [contenteditable="true"], [role="dialog"]')) return;
      e.preventDefault();
      space.current();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  return (
    <Card withBorder p="xs" aria-label="Timeline" role="group">
      <Group gap="xs" wrap="nowrap">
        <ActionIcon variant="light" aria-label={playing ? 'Pause' : 'Play'} disabled={!total} onClick={play}>{playing ? <IconPlayerPause size={16} /> : <IconPlayerPlay size={16} />}</ActionIcon>
        <ActionIcon variant="default" aria-label="Previous dated day" disabled={!min} onClick={() => step(-1)}><IconPlayerSkipBack size={16} /></ActionIcon>
        <ActionIcon variant="default" aria-label="Next dated day" disabled={!min} onClick={() => step(1)}><IconPlayerSkipForward size={16} /></ActionIcon>
        <Slider style={{ flex: 1 }} aria-label="Show records up to this date" disabled={!total} min={0} max={Math.max(total, 1)} value={total ? value : 1} label={null} onChange={(v) => { setPlaying(false); go(v); }} />
        <ActionIcon variant="subtle" color="gray" aria-label="Close the timeline (T)" onClick={onClose}><IconX size={16} /></ActionIcon>
      </Group>
      <Group gap="sm" mt={6}>
        <Text size="sm" role="status">{at || 'Everything'} · {shownCount} of {nodes.length} records shown</Text>
        <SegmentedControl size="xs" value={mode} onChange={(v) => { setPlaying(false); onMode(v as TMode); }} data={[{ value: 'records', label: 'Records' }, { value: 'links', label: 'Links' }]} />
        <Switch size="xs" label="Undated records" checked={undated} disabled={mode === 'links'} onChange={(e) => onUndated(e.currentTarget.checked)} />
        <NativeSelect size="xs" aria-label="Play speed" value={String(speed)} onChange={(e) => setSpeed(Number(e.currentTarget.value))} data={[{ value: '1', label: '1×' }, { value: '2', label: '2×' }, { value: '4', label: '4×' }]} />
        <Button size="compact-xs" variant="default" disabled={!at} onClick={() => { setPlaying(false); onAt(''); }}>Reset</Button>
      </Group>
      <Text size="xs" c="dimmed" mt={4}>{min ? `Dated ${mode} run from ${min} to ${end}.` : `Nothing here has a date for ${mode}.`}</Text>
    </Card>
  );
}
