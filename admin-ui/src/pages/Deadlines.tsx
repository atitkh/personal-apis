import { EntityPicker } from '../components/pickers';
import { Alert, Anchor, Badge, Box, Button, Card, Group, SegmentedControl, Select, SimpleGrid, Skeleton, Stack, Switch, Table, Text, Textarea, TextInput } from '@mantine/core';
import { IconAlertTriangle, IconCalendarDue, IconCheck, IconClockHour4, IconPlus, IconReceipt, IconRepeat, IconSearch, IconTable, IconTimeline } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api, ApiError } from '../api';
import { Ask, ConfirmModal, DeleteModal, Doomed, History, Revision, toast, useAct } from '../components/records';
import { useDirtyGuard } from '../components/dirty';
import { EmptyState, PageHeader, StatCard } from '../components/ui';
import { DetailModal } from '../components/DetailModal';

interface Deadline {
  id: number; title: string; kind: string; status: string; due_date: string; due_time?: string | null; repeat_kind: string; repeat_n?: number | null;
  lead_days: number; urgent_days: number; issuer?: string | null; reference?: string | null; amount_cents?: number | null; currency?: string | null;
  cycle?: string | null; auto_renew?: boolean | number | null; cancel_by?: string | null; trip_id?: number | null; notes?: string | null;
  days_left: number; overdue?: boolean; window?: string; done_at?: string | null; updated_at?: string; rev?: number; history?: Revision[];
}
interface List { deadlines: Deadline[]; total: number }

const KINDS: [string, string][] = [['document', 'Document'], ['insurance', 'Insurance'], ['license', 'Licence'], ['subscription', 'Subscription'],
  ['membership', 'Membership'], ['bill', 'Bill'], ['task', 'Task'], ['other', 'Other']];
const KIND = Object.fromEntries(KINDS);
const MONEY_KINDS = ['subscription', 'membership', 'bill'];
// Start warning and urgent days a kind begins with (the same words the briefing uses).
const WINDOWS: Record<string, [number, number]> = { document: [90, 14], license: [60, 14], insurance: [30, 7], subscription: [7, 3], membership: [14, 3], bill: [7, 2], task: [7, 2], other: [7, 2] };
const STATUS: Record<string, string> = { active: 'Active', done: 'Done', ended: 'Ended' };
const CYCLES: [string, string][] = [['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every 3 months'], ['yearly', 'Every year']];
const PER: Record<string, string> = { weekly: 'per week', monthly: 'per month', quarterly: 'per quarter', yearly: 'per year' };
const PER_MONTH: Record<string, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };
const REPEATS: [string, string][] = [['none', 'Does not repeat'], ['yearly', 'Every year'], ['monthly', 'Every month'], ['every_n_months', 'Every N months']];
const options = (list: [string, string][]) => list.map(([value, label]) => ({ value, label }));

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const money = (cents: number, currency: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
};
const amountText = (d: Deadline) => (d.amount_cents != null && d.currency ? `${money(d.amount_cents, d.currency)}${d.cycle ? ` ${PER[d.cycle]}` : ''}` : '');
const repeatText = (d: Deadline) => (d.repeat_kind === 'yearly' ? 'every year' : d.repeat_kind === 'monthly' ? 'every month'
  : d.repeat_kind === 'every_n_months' ? `every ${plural(d.repeat_n ?? 0, 'month')}` : '');
const dueText = (d: Deadline) => {
  if (d.status !== 'active') return STATUS[d.status]?.toLowerCase() ?? d.status;
  const n = d.days_left;
  return n < 0 ? `overdue by ${plural(-n, 'day')}` : n === 0 ? 'due today' : `in ${plural(n, 'day')}`;
};
function WindowBadge({ d }: { d: Deadline }) {
  const [color, word] = d.status !== 'active' ? ['gray', STATUS[d.status] ?? d.status] : d.overdue ? ['red', 'Overdue']
    : d.window === 'urgent' ? ['orange', 'Urgent'] : d.window === 'attention' ? ['yellow', 'Soon'] : ['gray', 'Later'];
  return <Badge size="sm" variant="light" color={color}>{word}</Badge>;
}

/* ---------- form ---------- */

const startValues = (d?: Deadline) => ({
  title: d?.title ?? '', kind: d?.kind ?? 'document', due_date: d?.due_date ?? '', due_time: d?.due_time ?? '', repeat_kind: d?.repeat_kind ?? 'none',
  repeat_n: String(d?.repeat_n ?? ''), lead_days: String(d?.lead_days ?? 90), urgent_days: String(d?.urgent_days ?? 14), issuer: d?.issuer ?? '',
  reference: d?.reference ?? '', amount: d?.amount_cents == null ? '' : (d.amount_cents / 100).toFixed(2),
  currency: d?.currency ?? (d && MONEY_KINDS.includes(d.kind) ? 'USD' : ''), cycle: d?.cycle ?? '',
  auto_renew: d?.auto_renew == null ? '' : d.auto_renew ? 'yes' : 'no', cancel_by: d?.cancel_by ?? '', trip_id: String(d?.trip_id ?? ''), notes: d?.notes ?? '',
});
type Values = ReturnType<typeof startValues>;

// What the form would send, normalised (null = empty). Fields that do not apply to the kind or repeat are null.
function clean(v: Values): Record<string, string | number | boolean | null> {
  const t = (s: string) => s.trim() || null;
  const isMoney = MONEY_KINDS.includes(v.kind);
  const whole = (s: string) => (t(s) == null ? null : /^\d+$/.test(s.trim()) ? Number(s) : NaN);
  const amount = isMoney ? t(v.amount) : null;
  return {
    title: t(v.title), kind: v.kind, due_date: t(v.due_date), due_time: t(v.due_time), repeat_kind: v.repeat_kind || 'none',
    repeat_n: v.repeat_kind === 'every_n_months' ? whole(v.repeat_n) : null,
    lead_days: whole(v.lead_days), urgent_days: whole(v.urgent_days), issuer: t(v.issuer), reference: t(v.reference),
    amount_cents: amount == null ? null : /^\d+([.,]\d{1,2})?$/.test(amount) ? Math.round(Number(amount.replace(',', '.')) * 100) : NaN,
    currency: isMoney ? t(v.currency)?.toUpperCase() ?? null : null, cycle: isMoney ? t(v.cycle) : null,
    auto_renew: isMoney && v.auto_renew ? v.auto_renew === 'yes' : null, cancel_by: isMoney ? t(v.cancel_by) : null,
    trip_id: whole(v.trip_id), notes: t(v.notes),
  };
}

// The API names a problem by code, not by field.
const CODE_FIELD: Record<string, string> = { bad_title: 'title', bad_date: 'due_date', bad_time: 'due_time', bad_repeat_n: 'repeat_n', bad_repeat: 'repeat_kind', bad_window: 'lead_days',
  bad_currency: 'currency', bad_trip: 'trip_id', bad_amount_cents: 'amount', bad_lead_days: 'lead_days', bad_urgent_days: 'urgent_days' };

function problem(n: ReturnType<typeof clean>): [string, string] | null {
  const bad = (x: unknown, max: number) => typeof x !== 'number' || !Number.isInteger(x) || x > max;
  if (!n.title) return ['title', 'Give it a title.'];
  if (!n.due_date) return ['due_date', 'Give the due date.'];
  if (n.repeat_kind === 'every_n_months' && (bad(n.repeat_n, 600) || Number(n.repeat_n) < 1)) return ['repeat_n', 'Give the number of months, 1 to 600.'];
  if (bad(n.lead_days, 730)) return ['lead_days', 'Start warning is a whole number of days, 0 to 730.'];
  if (bad(n.urgent_days, 730)) return ['urgent_days', 'Urgent is a whole number of days, 0 to 730.'];
  if (Number(n.urgent_days) > Number(n.lead_days)) return ['urgent_days', 'Urgent cannot start earlier than the start warning.'];
  if (Number.isNaN(n.amount_cents)) return ['amount', 'The amount is a number like 9.99.'];
  if (n.amount_cents != null && !n.currency) return ['currency', 'Give the currency, for example USD.'];
  if (n.trip_id != null && !(Number(n.trip_id) > 0)) return ['trip_id', 'The trip id is a positive whole number.'];
  return null;
}

function DeadlineForm({ item, onSave }: { item?: Deadline; onSave: (body: Record<string, unknown>) => Promise<unknown> }) {
  const [v, setV] = useState(() => startValues(item));
  const [touched, setTouched] = useState(() => !!item && (item.lead_days !== (WINDOWS[item.kind] ?? WINDOWS.other)[0] || item.urgent_days !== (WINDOWS[item.kind] ?? WINDOWS.other)[1]));
  const [showRef, setShowRef] = useState(false);
  const [relink, setRelink] = useState(false);
  useDirtyGuard(JSON.stringify(v) !== JSON.stringify(startValues(item)));
  const [error, setError] = useState<[string, string] | null>(null);
  const [busy, setBusy] = useState(false);
  const put = (k: keyof Values, value: string) => setV((old) => ({ ...old, [k]: value }));
  const bind = (k: keyof Values) => ({
    value: v[k],
    error: error?.[0] === k ? error[1] : undefined,
    onChange: (e: { currentTarget: { value: string } }) => { if (k === 'lead_days' || k === 'urgent_days') setTouched(true); put(k, e.currentTarget.value); },
  });
  const setKind = (kind: string) => setV((old) => {
    const [lead, urgent] = WINDOWS[kind] ?? WINDOWS.other;
    return {
      ...old, kind,
      ...(touched ? {} : { lead_days: String(lead), urgent_days: String(urgent) }),
      currency: MONEY_KINDS.includes(kind) && !old.currency ? 'USD' : old.currency,
    };
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const now = clean(v);
    const wrong = problem(now);
    if (wrong) return setError(wrong);
    const base = clean(startValues(item));
    const body = Object.fromEntries(Object.entries(now).filter(([k, x]) => (item ? !Object.is(x, base[k]) : x != null && !(k === 'repeat_kind' && x === 'none'))));
    if (item && relink && now.issuer) body.issuer = now.issuer;
    if (!Object.keys(body).length) return toast('Nothing changed', 'blue');
    setBusy(true);
    try {
      await onSave(body);
    } catch (x) {
      setError([(x instanceof ApiError && CODE_FIELD[x.data.code ?? '']) || '', (x as Error).message]);
    } finally {
      setBusy(false);
    }
  };
  const lead = Number(v.lead_days);
  const urgent = Number(v.urgent_days);
  const before = (n: number) => (n === 0 ? 'on the day' : `${plural(n, 'day')} before`);
  const sentence = !/^\d+$/.test(v.lead_days) || !/^\d+$/.test(v.urgent_days) ? 'Give both numbers as whole days.'
    : urgent > lead ? 'Urgent cannot start earlier than the start warning.' : `You will see it from ${before(lead)}, urgent from ${before(urgent)}.`;

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="sm">
        <TextInput label="Title" maxLength={120} placeholder="Passport renewal" {...bind('title')} />
        <Group grow align="flex-start">
          <Select label="Kind" data={options(KINDS)} value={v.kind} allowDeselect={false} onChange={(x) => setKind(x ?? 'other')} />
          <EntityPicker kinds={['organization']} label="Issuer (optional)" maxLength={120} value={v.issuer} onChange={(x) => put('issuer', x)} onCreated={() => setRelink(true)} />
        </Group>
        <Group grow align="flex-start">
          <TextInput type="date" label="Due date" {...bind('due_date')} />
          <TextInput type="time" label="Due time (optional)" {...bind('due_time')} />
        </Group>
        <Group grow align="flex-start">
          <Select label="Repeats" data={options(REPEATS)} value={v.repeat_kind} allowDeselect={false} onChange={(x) => put('repeat_kind', x ?? 'none')} error={error?.[0] === 'repeat_kind' ? error[1] : undefined} />
          {v.repeat_kind === 'every_n_months' && <TextInput type="number" label="Months between" min={1} max={600} {...bind('repeat_n')} />}
        </Group>
        <Group grow align="flex-start">
          <TextInput type="number" label="Start warning (days before)" min={0} max={730} {...bind('lead_days')} />
          <TextInput type="number" label="Urgent (days before)" min={0} max={730} {...bind('urgent_days')} />
        </Group>
        <Text size="xs" c="dimmed" aria-live="polite">{sentence}</Text>
        {MONEY_KINDS.includes(v.kind) && (
          <>
            <Group grow align="flex-start">
              <TextInput label="Amount" inputMode="decimal" placeholder="9.99" description="A planned amount, not a payment." {...bind('amount')} />
              <TextInput label="Currency" maxLength={3} description="Three letters, like USD." {...bind('currency')} />
            </Group>
            <Group grow align="flex-start">
              <Select label="Billing cycle" placeholder="Not set" clearable data={options(CYCLES)} value={v.cycle || null} onChange={(x) => put('cycle', x ?? '')} />
              <Select label="Renews by itself" placeholder="Not set" clearable data={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No, I have to renew it' }]} value={v.auto_renew || null} onChange={(x) => put('auto_renew', x ?? '')} />
            </Group>
            <TextInput type="date" label="Cancel by" description="The last day to cancel before it renews." {...bind('cancel_by')} />
          </>
        )}
        <Group align="flex-end" wrap="nowrap">
          <TextInput type={showRef ? 'text' : 'password'} label="Reference (optional)" maxLength={120} autoComplete="off" style={{ flex: 1 }} {...bind('reference')} />
          <Button variant="default" aria-pressed={showRef} onClick={() => setShowRef(!showRef)}>{showRef ? 'Hide' : 'Show'}</Button>
        </Group>
        <TextInput type="number" label="Trip id (optional)" description="The number of a trip in Flights." min={1} {...bind('trip_id')} />
        <Textarea label="Notes" maxLength={2000} autosize minRows={3} {...bind('notes')} />
        {error && <Text size="sm" c="red" role="alert">{error[1]}</Text>}
        <Group justify="flex-end"><Button type="submit" loading={busy}>{item ? 'Save changes' : 'Add deadline'}</Button></Group>
      </Stack>
    </form>
  );
}

/* ---------- compare two revisions (the reference is never shown) ---------- */

const lines = (d: Deadline): [string, string][] => [
  ['Title', d.title], ['Kind', KIND[d.kind] ?? d.kind], ['Status', STATUS[d.status] ?? d.status], ['Due', `${d.due_date} ${d.due_time ?? ''}`.trim()],
  ['Repeats', repeatText(d) || 'no'], ['Start warning', `${plural(d.lead_days, 'day')} before`], ['Urgent', `${plural(d.urgent_days, 'day')} before`],
  ['Issuer', d.issuer || 'none'], ['Amount', amountText(d) || 'none'], ['Renews by itself', d.auto_renew == null ? 'not set' : d.auto_renew ? 'yes' : 'no'],
  ['Cancel by', d.cancel_by || 'none'], ['Trip id', String(d.trip_id ?? 'none')], ['Notes', d.notes || 'none'],
];

function Compare({ current, rev }: { current: Deadline; rev: number }) {
  const older = useQuery({ queryKey: ['deadlines', 'item', current.id, rev], queryFn: () => api<Deadline>(`/deadlines/${current.id}?rev=${rev}`) });
  if (older.error) return <Alert color="red">{(older.error as Error).message}</Alert>;
  if (!older.data) return <Skeleton h={80} />;
  const now = lines(current);
  const changed = lines(older.data).map(([label, was], i) => [label, was, now[i][1]]).filter(([, was, is]) => was !== is);
  if (!changed.length) return <Text size="sm" c="dimmed">No visible difference from revision {rev}.</Text>;
  return (
    <Table>
      <Table.Thead><Table.Tr><Table.Th>Field</Table.Th><Table.Th>Revision {rev}</Table.Th><Table.Th>Current</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>{changed.map((row) => <Table.Tr key={row[0]}>{row.map((c, i) => <Table.Td key={i}>{c}</Table.Td>)}</Table.Tr>)}</Table.Tbody>
    </Table>
  );
}

/* ---------- page ---------- */

/* ---------- timeline: what is due, grouped by how soon ---------- */

const GROUPS: { key: string; label: string; hint: string; color: string; test: (d: Deadline) => boolean }[] = [
  { key: 'overdue', label: 'Overdue', hint: 'Past the date', color: 'red', test: (d) => !!d.overdue },
  { key: 'week', label: 'This week', hint: 'Next 7 days', color: 'orange', test: (d) => d.days_left <= 7 },
  { key: 'month', label: 'This month', hint: 'Next 30 days', color: 'yellow', test: (d) => d.days_left <= 30 },
  { key: 'later', label: 'Later', hint: 'More than 30 days away', color: 'blue', test: () => true },
];

function DayChip({ d, color }: { d: Deadline; color: string }) {
  const n = d.days_left;
  const big = n === 0 ? 'Today' : String(Math.abs(n));
  const small = n === 0 ? '' : n < 0 ? (Math.abs(n) === 1 ? 'day late' : 'days late') : n === 1 ? 'day' : 'days';
  return (
    <Box w={64} h={64} style={{ flex: 'none', borderRadius: 'var(--mantine-radius-md)', background: `var(--mantine-color-${color}-light)`, color: `var(--mantine-color-${color}-light-color)`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
      <Text fw={700} fz={n === 0 ? 15 : 22} lh={1} c="inherit">{big}</Text>
      {small && <Text fz={11} fw={500} c="inherit">{small}</Text>}
    </Box>
  );
}

function Timeline({ rows, onOpen, onDone }: { rows: Deadline[]; onOpen: (id: number) => void; onDone: (d: Deadline) => void }) {
  const placed = new Map<string, Deadline[]>();
  for (const d of [...rows].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id)) {
    const g = GROUPS.find((x) => x.test(d))!;
    placed.set(g.key, [...(placed.get(g.key) ?? []), d]);
  }
  return (
    <Stack gap="lg">
      {GROUPS.filter((g) => placed.has(g.key)).map((g) => (
        <Stack key={g.key} gap="xs">
          <Group gap={8}>
            <Box w={10} h={10} style={{ borderRadius: '50%', background: `var(--mantine-color-${g.color}-6)` }} />
            <Text fw={600}>{g.label}</Text>
            <Badge variant="light" color={g.color} circle={placed.get(g.key)!.length < 10}>{placed.get(g.key)!.length}</Badge>
            <Text size="xs" c="dimmed">{g.hint}</Text>
          </Group>
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="sm">
            {placed.get(g.key)!.map((d) => (
              <Card key={d.id} padding="sm" className="deadline-card" style={{ cursor: 'pointer' }} onClick={() => onOpen(d.id)}>
                <Group wrap="nowrap" gap="md" align="center">
                  <DayChip d={d} color={g.color} />
                  <Box style={{ flex: 1, minWidth: 0 }}>
                    <Text fw={600} size="sm" lineClamp={1}>{d.title}</Text>
                    <Group gap={6} mt={2} wrap="wrap">
                      <Badge size="xs" variant="outline" color="gray">{KIND[d.kind] ?? d.kind}</Badge>
                      {d.issuer && <Text size="xs" c="dimmed">{d.issuer}</Text>}
                      {repeatText(d) && <Badge size="xs" variant="light" color="gray" leftSection={<IconRepeat size={10} />} tt="none">{repeatText(d)}</Badge>}
                    </Group>
                    <Text size="xs" c="dimmed" mt={2}>{day(d.due_date)}{d.due_time ? ` ${d.due_time}` : ''}{amountText(d) ? ` · ${amountText(d)}` : ''}</Text>
                  </Box>
                  <Button size="compact-sm" variant="light" color={g.color} leftSection={<IconCheck size={14} />} style={{ flex: 'none' }}
                    onClick={(e) => { e.stopPropagation(); onDone(d); }}>Done</Button>
                </Group>
              </Card>
            ))}
          </SimpleGrid>
        </Stack>
      ))}
    </Stack>
  );
}

export function Deadlines() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const tab = get('tab') === 'all' || get('tab') === 'done' ? get('tab') : 'upcoming';
  const f = {
    kind: KIND[get('kind')] ? get('kind') : '',
    q: get('q').slice(0, 80),
    overdue: tab === 'upcoming' && get('overdue') === '1',
    status: tab === 'all' && STATUS[get('status')] ? get('status') : '',
  };
  const openId = /^\d+$/.test(get('id')) ? get('id') : '';
  const adding = get('new') === '1';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [view, setView] = useState<'timeline' | 'table'>('timeline');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [compare, setCompare] = useState(0);
  const act = useAct('deadlines');

  const byStatus = (status: string) => ({ queryKey: ['deadlines', 'list', status], queryFn: () => api<List>(`/deadlines?status=${status}&limit=200`) });
  const active = useQuery(byStatus('active'));
  const done = useQuery(byStatus('done'));
  const ended = useQuery(byStatus('ended'));
  const item = useQuery({ queryKey: ['deadlines', 'item', openId], queryFn: () => api<Deadline>(`/deadlines/${openId}`), enabled: !!openId });

  const live = active.data?.deadlines ?? [];
  const finished = [...(done.data?.deadlines ?? []), ...(ended.data?.deadlines ?? [])]
    .sort((a, b) => ((b.done_at || b.updated_at || '') < (a.done_at || a.updated_at || '') ? -1 : 1));
  const rows = tab === 'upcoming' ? live : tab === 'done' ? finished : [...live, ...finished].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
  const total = (tab === 'done' ? 0 : active.data?.total ?? 0) + (tab === 'upcoming' ? 0 : (done.data?.total ?? 0) + (ended.data?.total ?? 0));
  const needle = f.q.trim().toLowerCase();
  const shown = rows.filter((d) => (!f.kind || d.kind === f.kind) && (!f.overdue || d.overdue) && (!f.status || d.status === f.status)
    && (!needle || [d.title, d.issuer, KIND[d.kind], d.kind].some((t) => t && String(t).toLowerCase().includes(needle))));

  const priced = live.filter((d) => MONEY_KINDS.includes(d.kind) && d.amount_cents != null && d.currency);
  const perMonth = new Map<string, number>();
  for (const d of priced) if (d.cycle) perMonth.set(d.currency!, (perMonth.get(d.currency!) ?? 0) + d.amount_cents! * PER_MONTH[d.cycle]);
  const loose = priced.filter((d) => !d.cycle).length;

  const post = (path: string, body?: object) => api<{ status?: string; next_due?: string }>(path, { method: 'POST', body: body && JSON.stringify(body) });
  const markDone = (d: Deadline) => act(async () => {
    const res = await post(`/deadlines/${d.id}/done`);
    toast(res.status === 'rolled' && res.next_due ? `${d.title} done. Next due ${day(res.next_due)}` : `${d.title} done`);
  });
  const reopen = (d: Deadline) => act(() => api(`/deadlines/${d.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'active' }) }), `${d.title} reopened`);
  const end = (d: Deadline) => setAsk({
    title: `End ${d.title}?`, body: 'It stays in your list and its history, marked Ended, and no more reminders come. You can reopen it at any time.',
    confirm: 'End this deadline', danger: true, run: () => act(() => post(`/deadlines/${d.id}/end`), `${d.title} ended`),
  });
  const destroy = async (d: Deadline) => {
    try {
      const pre = await api<{ label: string; counts: { revisions: number } }>(`/deadlines/${d.id}/delete-preview`);
      setDoomed({
        path: `/deadlines/${d.id}`, title: `Delete ${pre.label}?`, after: () => set({ id: '' }),
        goes: [`The deadline ${pre.label}`, plural(pre.counts.revisions, 'revision'), 'Any reminder for it in the briefing and on Today'],
        stays: ['Anything outside this hub: the bill, the policy or the subscription itself'],
      });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };
  const open = (id: number) => { setCompare(0); set({ id: String(id), new: '' }); };
  const it = openId && String(item.data?.id) === openId ? item.data : undefined;
  const error = active.error || done.error || ended.error;

  return (
    <Stack gap="md">
      <PageHeader title="Deadlines" description="Dates you must not miss: renewals, expiries, bills and tasks."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>Add deadline</Button>} />
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="sm">
        <StatCard label="Active" value={active.data?.total ?? '-'} icon={IconCalendarDue} onClick={() => set({ tab: '', overdue: '', status: '' })} active={tab === 'upcoming' && !f.overdue} />
        <StatCard label="Overdue" value={active.data ? live.filter((d) => d.overdue).length : '-'} icon={IconAlertTriangle} color="red" onClick={() => set({ tab: '', overdue: f.overdue ? '' : '1', status: '' })} active={f.overdue} />
        <StatCard label="Urgent or soon" value={active.data ? live.filter((d) => !d.overdue && (d.window === 'urgent' || d.window === 'attention')).length : '-'} icon={IconClockHour4} color="orange" />
        <StatCard label="Planned per month" icon={IconReceipt} color="teal"
          value={perMonth.size ? [...perMonth].map(([c, cents]) => money(Math.round(cents), c)).join(' + ') : '-'}
          detail={`Planned amounts, not payments.${loose ? ` ${loose} without a cycle left out.` : ''}`} />
      </SimpleGrid>
      <Card padding="sm">
        <Group gap="sm">
          <SegmentedControl value={tab} onChange={(x) => set({ tab: x === 'upcoming' ? '' : x, overdue: '', status: '' })} data={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'all', label: 'All' }, { value: 'done', label: 'Done' }]} />
          {tab === 'upcoming' && <SegmentedControl value={view} onChange={(x) => setView(x as 'timeline' | 'table')} data={[{ value: 'timeline', label: <Group gap={6} wrap="nowrap"><IconTimeline size={16} />Timeline</Group> }, { value: 'table', label: <Group gap={6} wrap="nowrap"><IconTable size={16} />Table</Group> }]} />}
          <TextInput placeholder="Search deadlines" aria-label="Search deadlines" leftSection={<IconSearch size={16} />} value={f.q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
          <Select aria-label="Kind" placeholder="All kinds" clearable data={options(KINDS)} value={f.kind || null} onChange={(x) => set({ kind: x ?? '' })} />
          {tab === 'all' && <Select aria-label="Status" placeholder="Any status" clearable data={options(Object.entries(STATUS))} value={f.status || null} onChange={(x) => set({ status: x ?? '' })} />}
          {tab === 'upcoming' && <Switch label="Overdue only" checked={f.overdue} onChange={(e) => set({ overdue: e.currentTarget.checked ? '1' : '' })} />}
        </Group>
      </Card>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {active.isPending || done.isPending || ended.isPending ? <Skeleton h={240} /> : !shown.length ? (
        <Card><EmptyState icon={IconCalendarDue}>{rows.length ? 'No deadline matches.' : tab === 'done' ? 'Nothing finished yet.' : 'No deadlines yet. Add the dates you must not miss.'}</EmptyState></Card>
      ) : (
        tab === 'upcoming' && view === 'timeline'
          ? <Timeline rows={shown} onOpen={open} onDone={markDone} />
          : <Card padding={0}>
          <Table.ScrollContainer minWidth={760}>
            <Table verticalSpacing="sm" horizontalSpacing="md">
              <Table.Thead><Table.Tr>{['Deadline', 'Kind', 'Due', 'When', 'Repeats', 'Amount', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
              <Table.Tbody>
                {shown.map((d) => (
                  <Table.Tr key={d.id}>
                    <Table.Td>
                      <Anchor component="button" type="button" fw={600} size="sm" c="inherit" ta="left" onClick={() => open(d.id)}>{d.title}</Anchor>
                      {d.issuer && <Text size="xs" c="dimmed">{d.issuer}</Text>}
                    </Table.Td>
                    <Table.Td><Badge size="sm" variant="outline" color="gray">{KIND[d.kind] ?? d.kind}</Badge></Table.Td>
                    <Table.Td><Text size="sm">{day(d.due_date)} {d.due_time}</Text><Text size="xs" c={d.overdue && d.status === 'active' ? 'red' : 'dimmed'}>{dueText(d)}</Text></Table.Td>
                    <Table.Td><WindowBadge d={d} /></Table.Td>
                    <Table.Td><Text size="xs" c="dimmed">{repeatText(d)}</Text></Table.Td>
                    <Table.Td><Text size="sm">{amountText(d)}</Text></Table.Td>
                    <Table.Td>
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        {d.status === 'active'
                          ? <Button size="compact-xs" variant="light" onClick={() => markDone(d)}>Done</Button>
                          : <Button size="compact-xs" variant="light" onClick={() => reopen(d)}>Reopen</Button>}
                        <Button size="compact-xs" variant="subtle" onClick={() => open(d.id)}>{d.status === 'active' ? 'Edit' : 'Open'}</Button>
                        {d.status !== 'active' && <Button size="compact-xs" variant="subtle" color="red" onClick={() => destroy(d)}>Delete</Button>}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Card>
      )}
      {total > rows.length && <Text size="xs" c="dimmed">Showing the first {rows.length} of {total} deadlines.</Text>}

      {adding && (
        <DetailModal onClose={() => set({ new: '' })} title="Add deadline" size="min(640px, 94vw)">
          <DeadlineForm onSave={async (body) => {
            await post('/deadlines', body);
            set({ new: '' });
            await act(async () => {}, 'Deadline added');
          }} />
        </DetailModal>
      )}

      {openId && (
        <DetailModal onClose={() => set({ id: '' })} title={it?.title ?? 'Deadline'} size="min(900px, 94vw)">
        {item.error ? <Alert color="red">{(item.error as Error).message}</Alert> : !it ? <Skeleton h={300} /> : (
          <Stack gap="lg">
            <Group gap="xs">
              <WindowBadge d={it} />
              <Text size="sm" c="dimmed">Due {day(it.due_date)}, {dueText(it)}, revision {it.rev}</Text>
            </Group>
            <Group>
              {it.status === 'active' ? (
                <>
                  <Button variant="light" onClick={() => markDone(it)}>Done</Button>
                  <Button variant="light" color="orange" onClick={() => end(it)}>End this deadline</Button>
                </>
              ) : <Button variant="light" onClick={() => reopen(it)}>Reopen</Button>}
            </Group>
            <DeadlineForm key={`${it.id}-${it.rev}`} item={it} onSave={async (body) => {
              await api(`/deadlines/${it.id}`, { method: 'PATCH', body: JSON.stringify(body) });
              await act(async () => {}, 'Changes saved');
            }} />
            <Linked domain="deadlines" id={it.id} />
            {compare > 0 && <Compare current={it} rev={compare} />}
            <History history={it.history ?? []} onCompare={setCompare} onRestore={(rev) => setAsk({
              title: `Restore revision ${rev}?`, body: `The fields of revision ${rev} become current, as a new revision. What you see now stays in the history.`,
              confirm: 'Restore', run: () => act(() => post(`/deadlines/${it.id}/restore`, { rev }), `Revision ${rev} restored`),
            })} />
            <Group><Button variant="subtle" color="red" onClick={() => destroy(it)}>Delete permanently</Button></Group>
          </Stack>
        )}
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="deadlines" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
