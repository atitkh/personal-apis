import { Alert, Button, Group, PasswordInput, Skeleton, Stack, Text, TextInput, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { IconChevronRight, IconPlus, type Icon } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { useAct } from '../components/records';
import { PageHeader } from '../components/ui';
import { AddCalendar } from './ConnectionCalendar';
import { AddConnector } from './Connectors';
import { ago, AppIcon, type Connection, type ConnectionsData, type ConnectionType, domainOf, Dot, flowsOf, isCalendar, lookOf, type SourcesData, stateOf, type Tone, toolLook, toolsOf, wordsShort } from './connectionsShared';
import './connections.css';

interface Flow { domain: string; words: string[] }
interface AppEntry { key: string; title: string; to: string; icon: Icon; color: string; tone: Tone; text: string; flows: Flow[]; allowed: number; still: boolean }

const WIDE = 860; // room for the lines
const FOLD = 6;
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function appsOf(data: ConnectionsData, sources?: SourcesData): AppEntry[] {
  const out: AppEntry[] = [];
  const shown = new Set<number>();
  for (const c of data.connections) {
    const tools = toolsOf(c, data.tools);
    if (tools) shown.add(tools.id);
    out.push({ key: `c${c.id}`, title: c.title, to: `/connections/${c.id}`, ...lookOf(c.type), ...stateOf(c), flows: flowsOf(c), allowed: tools?.allowed ?? 0, still: c.status !== 'connected' || c.source_paused });
  }
  const overland = sources?.sources.find((s) => s.source === 'overland');
  if (overland && (overland.key || overland.total)) {
    const { key, last_point_at: last } = overland;
    const fresh = last !== null && Date.now() - Date.parse(last) < 15 * 60000;
    out.push({
      key: 'overland', title: 'Overland', to: '/connections/overland', ...lookOf('overland'), flows: key ? [{ domain: 'locations', words: ['routes'] }] : [], allowed: 0, still: !key || key.paused,
      ...(!key ? { tone: 'none' as Tone, text: 'not set up now' } : key.paused ? { tone: 'none' as Tone, text: 'paused' }
        : { tone: (fresh ? 'good' : 'none') as Tone, text: last ? `${fresh ? 'live' : 'last data'}, ${ago(last)}` : 'no data yet' }),
    });
  }
  for (const t of data.tools) {
    if (shown.has(t.id)) continue;
    const state = t.changed ? { tone: 'warn' as Tone, text: `${count(t.changed, 'tool')} changed, please review` } : t.mode === 'off' ? { tone: 'none' as Tone, text: 'off' }
      : t.last_status === 'error' ? { tone: 'bad' as Tone, text: 'cannot be reached' } : { tone: 'none' as Tone, text: t.last_call_at ? `tools only, used ${ago(t.last_call_at)}` : 'tools only' };
    out.push({ key: `t${t.id}`, title: t.title || t.name, to: `/connections/tools/${t.id}`, ...toolLook(t), ...state, flows: [], allowed: t.allowed, still: false });
  }
  return out;
}

const State = ({ a }: { a: AppEntry }) => <Text size="xs" c="dimmed" component="span" display="flex" style={{ alignItems: 'center' }}><Dot tone={a.tone} />{a.text}</Text>;
const spoken = (a: AppEntry) => [...a.flows.map((f) => `brings ${f.words.join(', ')} to ${domainOf(f.domain).title}`), a.allowed ? `${count(a.allowed, 'tool')} for agents` : ''].filter(Boolean).join('; ') || 'brings in nothing';

/* ---------- wide: boxes and lines ---------- */

interface Line { app: string; domain: string; words: string; full: boolean; color: string; still: boolean; d: string; x: number; y: number }

function Lines({ apps, domains, value }: { apps: AppEntry[]; domains: string[]; value: (d: string) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const ends = useRef(new Map<string, HTMLElement>());
  const [lines, setLines] = useState<Line[]>([]);
  const [lit, setLit] = useState<string | null>(null);
  const hold = (key: string) => (el: HTMLElement | null) => { if (el) ends.current.set(key, el); else ends.current.delete(key); };

  useLayoutEffect(() => {
    const draw = () => {
      if (!box.current) return;
      const o = box.current.getBoundingClientRect();
      const placed: { x: number; y: number; w: number }[] = [];
      const next: Line[] = [];
      for (const a of apps) {
        const from = ends.current.get(a.key)?.getBoundingClientRect();
        if (!from) continue;
        const flows = [...a.flows.map((f) => ({ domain: f.domain, words: wordsShort(f.words) })), ...(a.allowed ? [{ domain: 'tools', words: '' }] : [])];
        flows.forEach((f, i) => {
          const to = ends.current.get(f.domain)?.getBoundingClientRect();
          if (!to) return;
          const [x1, y1, x2, y2] = [from.right - o.left, from.top + from.height / 2 - o.top, to.left - o.left, to.top + to.height / 2 - o.top];
          const bend = (x2 - x1) * 0.44;
          const at = (t: number) => {
            const mix = (p: number, q: number, r: number, s: number) => (1 - t) ** 3 * p + 3 * (1 - t) ** 2 * t * q + 3 * (1 - t) * t * t * r + t ** 3 * s;
            return { x: mix(x1, x1 + bend, x2 - bend, x2), y: mix(y1, y1, y2, y2) };
          };
          const w = f.words.length * 7 + 24;
          const free = (p: { x: number; y: number }) => p.x - w / 2 > x1 && p.x + w / 2 < x2 && placed.every((q) => Math.abs(q.x - p.x) > (q.w + w) / 2 + 4 || Math.abs(q.y - p.y) > 28);
          // Further along for each line of the same app, then wherever there is room
          const first = a.flows.length > 1 ? 0.48 + i * 0.17 : 0.3;
          const spot = [first, 0.3, 0.42, 0.55, 0.68, 0.22, 0.78].map(at).find(free) ?? at(first);
          if (f.words) placed.push({ ...spot, w });
          next.push({ app: a.key, domain: f.domain, words: f.words, full: Boolean(f.words), color: a.color, still: a.still, d: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, ...spot });
        });
      }
      setLines((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    draw();
    const seen = new ResizeObserver(draw);
    if (box.current) seen.observe(box.current);
    for (const el of ends.current.values()) seen.observe(el);
    return () => seen.disconnect();
  }, [apps, domains]);

  const is = (l: Line) => lit === l.app || lit === l.domain;
  const marks = (l: Line) => (lit === null ? {} : is(l) ? { 'data-lit': true } : { 'data-dim': true });
  const bring = (key: string) => ({ onMouseEnter: () => setLit(key), onMouseLeave: () => setLit(null), onFocus: () => setLit(key), onBlur: () => setLit(null) });
  const shown = [...lines].sort((a, b) => Number(is(a)) - Number(is(b))); // the last one drawn is in front
  return (
    <div className="cn-map" ref={box}>
      <svg className="cn-lines" aria-hidden>
        {shown.map((l) => <path key={`${l.app} ${l.domain}`} className="cn-line" data-kind={l.full ? 'data' : 'tools'} data-still={l.still || undefined} {...marks(l)} d={l.d} style={{ '--c': l.color } as CSSProperties} />)}
      </svg>
      <ul className="cn-list" aria-label="Apps">
        {apps.map((a) => (
          <li key={a.key} ref={hold(a.key)}>
            <Link to={a.to} className="cn-box" {...bring(a.key)}>
              <AppIcon icon={a.icon} color={a.color} />
              <span style={{ flex: 1, minWidth: 0 }}><span className="cn-name">{a.title}</span><State a={a} /><VisuallyHidden>{spoken(a)}</VisuallyHidden></span>
              <IconChevronRight size={20} color="var(--mantine-color-dimmed)" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <ul className="cn-list cn-to" aria-label="Where it goes">
        {domains.map((d) => {
          const { icon: I, title, to, color } = domainOf(d);
          return (
            <li key={d} ref={hold(d)} className={d === 'tools' ? 'cn-tools' : undefined}>
              <Link to={to} className="cn-box" {...bring(d)}><I size={22} color={color} aria-hidden /><span className="cn-name" style={{ flex: 1 }}>{title}</span><Text size="xs" c="dimmed" component="span">{value(d)}</Text></Link>
            </li>
          );
        })}
      </ul>
      {lines.filter((l) => l.full).map((l) => <span key={`${l.app} ${l.domain}`} className="cn-word" aria-hidden data-dim={lit !== null && !is(l) ? true : undefined} style={{ left: l.x, top: l.y }}>{l.words}</span>)}
    </div>
  );
}

/* ---------- narrow: cards ---------- */

function Cards({ apps, onAdd }: { apps: AppEntry[]; onAdd: () => void }) {
  return (
    <ul className="cn-list cn-cards">
      {apps.map((a) => (
        <li key={a.key}>
          <Link to={a.to} className="cn-box">
            <Group wrap="nowrap" component="span"><AppIcon icon={a.icon} color={a.color} size={50} /><span style={{ minWidth: 0 }}><span className="cn-name">{a.title}</span><State a={a} /></span></Group>
            <span style={{ flex: 1 }}>
              <Text size="xs" c="dimmed" component="span" display="block" mb={6}>Brings in</Text>
              {a.flows.length ? <Group gap={6} component="span">{a.flows.map((f) => <span key={f.domain} className="cn-pill">{f.words.slice(0, 2).join(', ')} to {domainOf(f.domain).short}</span>)}</Group>
                : <Text size="sm" c="dimmed" component="span">{a.allowed ? 'nothing, tools only' : 'nothing'}</Text>}
            </span>
            <Group justify="space-between" component="span"><Text size="xs" c="dimmed" component="span">Tools for agents</Text><Text size="xs" component="span">{a.allowed ? `${a.allowed} allowed` : 'none'}</Text></Group>
          </Link>
        </li>
      ))}
      <li><UnstyledButton className="cn-box cn-add" mih={140} onClick={onAdd}><Group gap="xs"><IconPlus size={18} />Add a connection</Group></UnstyledButton></li>
    </ul>
  );
}

/* ---------- adding ---------- */

function AddApp({ type, onClose }: { type: ConnectionType; onClose: () => void }) {
  const act = useAct('connections');
  const go = useNavigate();
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    let made: Connection | null = null;
    setBusy(true);
    const ok = await act(async () => { made = await api<Connection>('/connections', { method: 'POST', body: JSON.stringify({ type: type.type, address: address.trim(), token: token.trim() }) }); }, 'Saved. Now choose what it brings in.');
    setBusy(false);
    if (ok && made) go(`/connections/${(made as Connection).id}?add=1`);
  };
  return (
    <DetailModal title={`Connect ${type.title}`} onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <Text size="sm" c="dimmed">The hub only reads from it. Nothing comes in until you choose what, and agents get nothing by this.</Text>
        <TextInput label="Address" description="Best the one inside your network." placeholder={type.settings.address} value={address} onChange={(e) => setAddress(e.currentTarget.value)} />
        <PasswordInput label="Token" description={`${type.settings.token}. It is stored encrypted and never shown again.`} value={token} onChange={(e) => setToken(e.currentTarget.value)} autoComplete="off" />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save} disabled={!address.trim() || !token.trim()}>Connect</Button></Group>
      </Stack>
    </DetailModal>
  );
}

function AddConnection({ data, overland, onClose }: { data: ConnectionsData; overland: 'connected' | 'new' | null; onClose: () => void }) {
  const go = useNavigate();
  const [what, setWhat] = useState<ConnectionType | 'tools' | null>(null);
  if (what === 'tools') return <AddConnector onClose={onClose} />;
  if (what && isCalendar(what)) return <AddCalendar every={what.every?.default ?? 900} onClose={onClose} />;
  if (what) return <AddApp type={what} onClose={onClose} />;
  const choice = (key: string, look: { icon: Icon; color: string }, title: string, text: string, pick: () => void, there = false) => (
    <UnstyledButton key={key} className="cn-box" onClick={pick}><AppIcon {...look} /><span><span className="cn-name">{title}{there && <Text size="xs" c="teal" component="span" ml={8}>connected</Text>}</span><Text size="sm" c="dimmed" component="span" display="block">{there ? 'One is possible. Opens its page.' : text}</Text></span></UnstyledButton>
  );
  return (
    <DetailModal title="Add a connection" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        {data.types.map((t) => ({ t, there: t.several ? undefined : data.connections.find((c) => c.type === t.type) })).map(({ t, there }) => choice(t.type, lookOf(t.type), t.title, isCalendar(t) ? 'Meetings go to the lifelog once they are over. You can add several.' : 'Brings values into the hub. You choose which.', () => (there ? go(`/connections/${there.id}`) : setWhat(t)), Boolean(there)))}
        {overland && choice('overland', lookOf('overland'), 'Overland', 'Your phone sends where you are, with exact routes.', () => go('/connections/overland'), overland === 'connected')}
        {choice('tools', lookOf(''), 'A remote MCP server', 'Tools for agents. You approve each one.', () => setWhat('tools'))}
      </Stack>
    </DetailModal>
  );
}

export function Connections() {
  const q = useQuery({ queryKey: ['connections', 'all'], queryFn: () => api<ConnectionsData>('/connections'), refetchInterval: 30000 });
  const sources = useQuery({ queryKey: ['personal-data', 'sources'], queryFn: () => api<SourcesData>('/locations/sources'), refetchInterval: 60000 });
  const { ref, width } = useElementSize();
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const data = q.data;
  const apps = data ? appsOf(data, sources.data) : [];
  // Those that bring something in come first and always show
  const fixed = Math.max(FOLD, apps.filter((a) => a.flows.length).length);
  const shown = all || apps.length <= fixed + 1 ? apps : apps.slice(0, fixed);
  const allowed = data ? data.tools.reduce((n, t) => n + t.allowed, 0) : 0;
  const value = (d: string) => (d === 'locations' ? count(data!.counts.points, 'point') : d === 'health' ? count(data!.counts.health_days, 'day') : d === 'tools' ? `${allowed} allowed` : '');
  return (
    <Stack>
      <PageHeader title="Connections" description="What comes in from other apps, and where it goes" actions={<Button onClick={() => setAdding(true)} disabled={!data}>Add a connection</Button>} />
      {q.error && <Alert color="red">{q.error.message}</Alert>}
      {sources.error && <Alert color="orange">Overland could not be loaded. {sources.error.message}</Alert>}
      <div ref={ref}>
        {!data ? (q.isLoading && <Skeleton h={320} />) : width === 0 ? null : width >= WIDE && apps.length
          ? <Lines apps={shown} domains={['locations', 'health', 'lifelog', 'tools']} value={value} />
          : <Cards apps={shown} onAdd={() => setAdding(true)} />}
      </div>
      {data && apps.length > fixed + 1 && <Button variant="subtle" onClick={() => setAll(!all)} aria-expanded={all} style={{ alignSelf: 'flex-start' }}>{all ? 'Show fewer' : `Show ${apps.length - fixed} more`}</Button>}
      {adding && data && <AddConnection data={data} overland={!sources.data ? null : sources.data.sources.some((s) => s.source === 'overland' && s.key) ? 'connected' : 'new'} onClose={() => { setAdding(false); q.refetch(); sources.refetch(); }} />}
    </Stack>
  );
}
