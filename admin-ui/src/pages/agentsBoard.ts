// What the hub answers for the Agents overview and the page of one agent (services/agentsBoard.js), and the words and colours both pages share.
// Minutes that are null were not measured: they are never shown as 0.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { clock, lasting, MINUTE, plural } from './healthDay';

export type Span = 'day' | 'week' | 'month';
export type KindName = 'building' | 'reading' | 'testing' | 'editing' | 'deploying' | 'other';
export type Project = { slug: string; title: string } | null;
export interface Range { span: Span; date: string; first: string; last: string; today: string; tz: string; start: number; end: number; previous: string; next: string | null; days: { date: string; start: number; end: number }[] }
export interface Step { kind: string | null; folder: string | null; project: string | null; at: number | null; running: boolean }
export interface Now {
  since: number; last: number; work: (Step & { helpers: (Step & { id: string })[]; helperCount: number }) | null;
  task: { id: number; title: string | null; project: string | null } | null; done: { title: string | null } | null;
}
export interface Last { at: number; kind?: string; project: Project; folder?: string | null; change?: boolean; verb?: string; what?: string | null; title?: string | null }
export interface Agent {
  key: string; name: string; colour: number; shown: boolean; measured: boolean; since: number | null; now: Now | null; last: Last | null;
  minutes: number | null; with_atit_minutes: number | null; helper_minutes: number | null; changes: number; tasks_finished: number;
}
export interface Point { at: number; project: Project; change: boolean; verb: string; what: string | null; title: string | null }
export interface Stretch { start: number; end: number; project: Project; with_atit: { start: number; end: number }[] }
export interface Lane { stretches: Stretch[]; wrote: { at: number; project: Project }[]; points: Point[] }
export interface Day { date: string; minutes: number | null; with_atit_minutes: number | null; changes: number; tasks_finished: number; kinds?: Kind[] | null }
export interface Kind { kind: KindName; minutes: number }
export interface ProjectTime { project: Project; minutes: number | null; with_atit_minutes: number | null; changes: number; tasks_finished: number }
export interface Task { id: number; title: string; project: Project; state: 'claimed' | 'blocked' | 'next' | 'finished'; at: number | null; pr: { repo: string; number: number; url: string; state: string } | null }
interface Base { now: number; range: Range; signals_since: number | null }
export interface Board extends Base { agents: (Agent & { lane?: Lane; days?: Day[] })[]; projects: ProjectTime[]; kinds: Kind[] }
export interface AgentBoard extends Base {
  agent: Agent; kinds: Kind[] | null; lane?: Lane; days?: Day[]; tasks: Task[];
  projects: (ProjectTime & { folders: string[]; finished: { id: number; title: string; at: number }[]; pull_requests: number })[];
}

/* ---------- the range, kept in the address ---------- */

export const SPANS: Span[] = ['day', 'week', 'month'];
export const isLive = (r: Range) => r.first <= r.today && r.today <= r.last;

export function useRange() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('span') as Span;
  const span = SPANS.includes(asked) ? asked : 'day';
  const date = params.get('date');
  const query = (s: Span, d: string | null) => {
    const q = new URLSearchParams();
    if (s !== 'day') q.set('span', s);
    if (d) q.set('date', d);
    return q.toString() ? `?${q}` : '';
  };
  return { span, date, query, go: (s: Span, d: string | null) => setParams(query(s, d), { replace: true }) };
}

export function useBoard<T extends Base>(path: string, span: Span, date: string | null) {
  return useQuery({
    queryKey: ['agents-board', path, span, date],
    queryFn: () => api<T>(`/agents/board${path}?${new URLSearchParams({ span, ...(date ? { date } : {}) })}`),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data && !isLive(q.state.data.range) ? false : 15_000),
  });
}

/* ---------- colours ---------- */

// A project keeps the colour it got when this browser first saw it, the one used least by then, so it is the same on every page and day.
const SLOTS = 10, STORE = 'agents-project-colours';
let slots: Record<string, number> | null = null;
function known() {
  if (slots) return slots;
  slots = Object.create(null) as Record<string, number>;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(STORE) || '{}');
    if (kept && typeof kept === 'object') for (const [slug, n] of Object.entries(kept)) if (Number.isInteger(n) && n >= 0 && n < SLOTS) slots[slug] = n;
  } catch { /* nothing kept */ }
  return slots;
}
export function projectColour(project: Project) {
  if (!project) return 'var(--ab-none)';
  const all = known();
  if (all[project.slug] === undefined) {
    const used = Array.from({ length: SLOTS }, (_, i) => Object.values(all).filter((n) => n === i).length);
    all[project.slug] = used.indexOf(Math.min(...used));
    try { localStorage.setItem(STORE, JSON.stringify(all)); } catch { /* only for this visit */ }
  }
  return `var(--ab-${all[project.slug]})`;
}
export const KINDS: Record<KindName, [string, string]> = {
  building: ['Building', 'var(--ab-0)'], reading: ['Reading', 'var(--ab-1)'], testing: ['Testing', 'var(--ab-2)'],
  editing: ['Editing', 'var(--ab-3)'], deploying: ['Deploying', 'var(--ab-4)'], other: ['Other', 'var(--ab-none)'],
};

/* ---------- words ---------- */

export const NOT_MEASURED = 'time not measured';
export const time = (minutes: number) => (minutes > 0 ? lasting(minutes * MINUTE) : '0 min');
export const titleOf = (p: Project) => (p ? p.title : 'Project not known');
export const changesOf = (n: number) => (n ? plural(n, 'change') : 'no changes');
export const alone = (x: { minutes: number | null; with_atit_minutes: number | null }) => Math.max(0, (x.minutes ?? 0) - (x.with_atit_minutes ?? 0));

export const dayWords = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
export function rangeTitle(r: Range) {
  const year = r.first.slice(0, 4) === r.today.slice(0, 4) && r.last.slice(0, 4) === r.today.slice(0, 4) ? {} : { year: 'numeric' as const };
  if (r.span === 'month') return dayWords(r.first, { month: 'long', year: 'numeric' });
  if (r.span === 'day') return dayWords(r.first, { weekday: 'long', month: 'long', day: 'numeric', ...year });
  return `${dayWords(r.first, { month: 'long', day: 'numeric', ...year })} to ${dayWords(r.last, { month: 'long', day: 'numeric', ...year })}`;
}
export const spanWords = (r: Range) => (isLive(r) ? { day: 'today', week: 'this week', month: 'this month' }[r.span] : `that ${r.span}`);
const dateIn = (ms: number, tz: string) => new Date(ms).toLocaleDateString('en-CA', { timeZone: tz });
export function dayOf(ms: number, r: Range, now: number) {
  const date = dateIn(ms, r.tz);
  if (date === r.today) return 'today';
  if (date === dateIn(now - 24 * 60 * MINUTE, r.tz)) return 'yesterday';
  return dayWords(date, { month: 'short', day: 'numeric' });
}
function ago(ms: number, r: Range, now: number) {
  const m = Math.round((now - ms) / MINUTE);
  if (m < 1) return 'just now';
  if (m < 12 * 60) return `${lasting(m < 60 ? m * MINUTE : Math.round(m / 60) * 60 * MINUTE)} ago`;
  return `${dayOf(ms, r, now)} at ${clock(ms, r.tz)}`;
}

// Kind of a step: the face, the word while it goes on and the word afterwards (as on the live screens)
const DOING: Record<string, [string, string, string]> = {
  editing: ['typing', 'editing', 'edited'], scripting: ['typing', 'writing a script', 'wrote a script'], reading: ['reading', 'reading', 'read'],
  searching: ['searching', 'searching', 'searched'], browsing: ['searching', 'browsing', 'browsed'], testing: ['testing', 'testing', 'tested'],
  building: ['building', 'building', 'built'], running: ['running', 'running commands', 'ran commands'], looking: ['looking', 'looking at pictures', 'looked at pictures'],
  drawing: ['looking', 'drawing', 'drew'], saving: ['saving', 'saving', 'saved'], deploying: ['deploying', 'deploying', 'deployed'],
};
const doing = (kind: string) => DOING[kind] ?? ['running', 'working', 'worked'];
const place = (project: string | null | undefined) => (project ? ` in ${project}` : '');
export const actionWords = (p: { verb?: string; what?: string | null; title?: string | null }) => [p.verb, p.what, p.title].filter(Boolean).join(' ');
const small = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function nowWords(a: Agent, r: Range, now: number, since = false) {
  const n = a.now;
  if (!n) {
    if (!a.last) return 'nothing in the last two weeks';
    const did = a.last.kind ? `${doing(a.last.kind)[2]}${place(a.last.project?.title)}` : small(actionWords(a.last));
    return `${did}, ${ago(a.last.at, r, now)}`;
  }
  if (n.done) return n.done.title ? `finished ${n.done.title}` : 'finished a task';
  const helpers = n.work?.helperCount ?? 0;
  const says = n.work?.kind ? `${doing(n.work.kind)[1]}${place(n.work.project)}` : n.task?.title ? `working on ${n.task.title}` : 'working';
  return `${says}${since ? ` since ${clock(n.since, r.tz)}` : ''}${helpers ? `, with ${plural(helpers, 'helper')}` : ''}`;
}
export function faceOf(a: Agent, live: boolean, now: number) {
  if (!live) return { state: a.minutes || a.changes ? 'awake' : 'asleep', helpers: 0 };
  if (!a.now) return { state: 'asleep', helpers: 0 };
  const { work, done } = a.now;
  if (done) return { state: 'done', helpers: 0 };
  const helpers = work?.helperCount ?? 0;
  if (!work?.kind) return { state: helpers ? 'helpers' : 'awake', helpers };
  if (!work.running && now - (work.at ?? 0) > 20_000) return { state: helpers ? 'helpers' : 'thinking', helpers };
  return { state: doing(work.kind)[0], helpers };
}
export const pastWords = (a: Agent) => [a.tasks_finished ? `${plural(a.tasks_finished, 'task')} finished` : '', changesOf(a.changes)].filter(Boolean).join(', ');

// From when on there is time, when the range begins before that
export function sinceWords(since: number | null, r: Range, name?: string) {
  if (since === null) return name ? `${name} sends no work signals, so its time is not measured. You see its changes instead.` : 'No agent has sent work signals yet, so there is no time to show.';
  if (since <= r.start) return null;
  const at = `${dayWords(dateIn(since, r.tz), { month: 'long', day: 'numeric', year: 'numeric' })}, ${clock(since, r.tz)}`;
  return `Time is measured from ${at} on. Before that only changes are known.`;
}
