import { ActionIcon, Alert, Anchor, Badge, Breadcrumbs, Button, Card, Checkbox, Group, PasswordInput, Select, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { IconArrowRight, IconChevronDown, IconChevronRight, IconSearch, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { Ask, ConfirmModal, toast, useAct } from '../components/records';
import { EmptyState, SectionCard } from '../components/ui';
import { type CalendarTest, EditCalendar, testText } from './ConnectionCalendar';
import { ago, AppIcon, type Connection as Conn, type ConnectionsData, domainOf, Dot, type Feed, type FeedGroup, groupsOf, isCalendar, lookOf, QuietAlert, type Role, type SourcesData, stateOf, toolsOf } from './connectionsShared';
import './connections.css';

type Choice = Pick<Feed, 'item' | 'role' | 'name' | 'device' | 'enabled'>;
const choiceOf = ({ item, role, name, device, enabled }: Choice): Choice => ({ item, role, name, device, enabled });
const same = (a: { item: string; role: string }, b: { item: string; role: string }) => a.item === b.item && a.role === b.role;
const newest = (feeds: Feed[]) => feeds.reduce<string | null>((max, f) => (f.last_value_at && (!max || f.last_value_at > max) ? f.last_value_at : max), null);
const every = (s: number) => (s < 60 ? `every ${s} s` : s === 3600 ? 'every hour' : `every ${Math.round(s / 60)} min`);

/* ---------- what it brings in ---------- */

function GroupRow({ g, busy, onSet, onRemove }: { g: FeedGroup; busy: boolean; onSet: (feeds: Feed[], on: boolean) => void; onRemove: (f: Feed) => void }) {
  const [open, setOpen] = useState(false);
  const { icon: I, title, to, color } = domainOf(g.domain);
  const on = g.feeds.filter((f) => f.enabled);
  const last = newest(on.length ? on : g.feeds);
  const devices = [...new Set(g.feeds.map((f) => f.device).filter(Boolean))].join(', ');
  return (
    <>
      <div className="cn-row">
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <ActionIcon variant="subtle" color="gray" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${g.title}: ${open ? 'hide' : 'show'} the single items`}>{open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}</ActionIcon>
          <div style={{ minWidth: 0 }}><Text fw={600} size="sm">{g.title}</Text><Text size="xs" c="dimmed">{[devices, on.length === g.feeds.length ? '' : `${on.length} of ${g.feeds.length} on`].filter(Boolean).join(' · ') || `${g.feeds.length} items`}</Text></div>
        </Group>
        <Link to={to} className="cn-goes"><IconArrowRight size={16} color="var(--mantine-color-dimmed)" aria-label="goes to" /><I size={17} color={color} aria-hidden /><Text size="sm" component="span" truncate>{title}</Text></Link>
        <Text size="xs" c="dimmed">{last ? ago(last) : on.length ? 'no value yet' : 'not used'}</Text>
        <Switch checked={on.length > 0} disabled={busy} onChange={(e) => onSet(g.feeds, e.currentTarget.checked)} aria-label={g.title} />
      </div>
      {open && (
        <div className="cn-items">
          {g.feeds.map((f) => (
            <div key={f.id} className="cn-item">
              <div style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm">{f.label}</Text>
                <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }} title={f.item}>{f.name || f.item} · {f.last_value_at ? ago(f.last_value_at) : 'no value yet'}{f.every_seconds ? ` · read ${every(f.every_seconds)}` : ''}</Text>
              </div>
              <Switch size="sm" checked={f.enabled} disabled={busy} onChange={(e) => onSet([f], e.currentTarget.checked)} aria-label={`${f.label}, ${f.name || f.item}`} />
              <ActionIcon variant="subtle" color="gray" disabled={busy} onClick={() => onRemove(f)} aria-label={`Take ${f.name || f.item} off the list`}><IconX size={15} /></ActionIcon>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/* ---------- adding items ---------- */

interface Found { item: string; name: string; device: string | null; kind: string; unit: string | null; suggested: string | null }
const PAGE = 60;

function AddItems({ c, roles, onSave, onClose }: { c: Conn; roles: Role[]; onSave: (more: Choice[]) => Promise<boolean>; onClose: () => void }) {
  const q = useQuery({ queryKey: ['connection-found', c.id], queryFn: () => api<{ items: Found[]; others: number }>(`/connections/${c.id}/discover`, { method: 'POST' }), gcTime: 0, refetchOnMount: 'always' });
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const many = new Set(roles.filter((r) => r.many).map((r) => r.role));
  const label = new Map(roles.map((r) => [r.role, r.label]));
  const inUse = new Set(c.feeds.filter((f) => f.enabled && !many.has(f.role)).map((f) => f.role));
  const unused = (q.data?.items ?? []).filter((i) => !c.feeds.some((f) => f.item === i.item));
  // Suggestions are ticked, unless something else is that already
  const picks = new Map<string, string>();
  for (const i of unused) {
    const role = i.item in chosen ? chosen[i.item] : i.suggested && !inUse.has(i.suggested) && !Object.values(chosen).includes(many.has(i.suggested) ? '' : i.suggested) ? i.suggested : null;
    if (role) picks.set(i.item, role);
  }
  const taken = new Set([...inUse, ...[...picks.values()].filter((r) => !many.has(r))]);
  const asked = words.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = unused.filter((i) => { const t = `${i.name} ${i.device ?? ''} ${i.item} ${i.kind}`.toLowerCase(); return asked.every((w) => t.includes(w)); })
    .sort((a, b) => Number(Boolean(b.suggested)) - Number(Boolean(a.suggested)));
  const pick = (item: string, role: string | null) => setChosen((was) => ({ ...was, [item]: role }));
  const options = (own?: string) => [...new Set(roles.map((r) => r.domain))].map((d) => ({
    group: domainOf(d).title, items: roles.filter((r) => r.domain === d).map((r) => ({ value: r.role, label: r.label, disabled: r.role !== own && taken.has(r.role) })),
  }));
  const save = async () => {
    setBusy(true);
    const ok = await onSave(unused.filter((i) => picks.has(i.item)).map((i) => ({ item: i.item, role: picks.get(i.item)!, name: i.name, device: i.device, enabled: true })));
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <DetailModal title={`Add from ${c.title}`} onClose={onClose} size="min(820px, 94vw)">
      {q.error ? <Alert color="red">{q.error.message}</Alert> : !q.data || q.isFetching ? <Stack><Text size="sm" c="dimmed" role="status">Asking {c.title} what there is…</Text><Skeleton h={240} /></Stack> : (
        <Stack>
          <Text size="sm" c="dimmed">Found but not used: {unused.length}. Tell the hub what a thing is, and it goes where that belongs. What is taken already is grey: switch that off first.</Text>
          <TextInput leftSection={<IconSearch size={16} />} placeholder="Search by name or device" aria-label="Search" value={words} onChange={(e) => setWords(e.currentTarget.value)} />
          <Stack gap={0} style={{ maxHeight: '50vh', overflowY: 'auto' }}>
            {hits.length === 0 && <Text size="sm" c="dimmed" py="md">Nothing found.</Text>}
            {hits.slice(0, PAGE).map((i) => {
              const role = picks.get(i.item);
              const usable = Boolean(i.suggested) && (role !== undefined || !taken.has(i.suggested!));
              return (
                <Group key={i.item} justify="space-between" py={8} pr="xs" style={{ borderTop: '1px solid var(--app-border)' }}>
                  <Checkbox style={{ flex: '1 1 240px', minWidth: 0 }} checked={role !== undefined} disabled={role === undefined && !usable} onChange={(e) => pick(i.item, e.currentTarget.checked ? i.suggested : null)}
                    label={<>{i.name} {i.suggested && <Badge size="xs" variant="light" ml={4}>suggested</Badge>}</>} description={[i.device, i.kind.replace(/_/g, ' '), i.unit].filter(Boolean).join(' · ')} />
                  <Select size="xs" w={230} searchable clearable placeholder="What is it?" aria-label={`What ${i.name} is`} data={options(role)} value={role ?? null} onChange={(r) => pick(i.item, r)} />
                </Group>
              );
            })}
            {hits.length > PAGE && <Text size="xs" c="dimmed" py="sm">{hits.length - PAGE} more. Search to see them.</Text>}
          </Stack>
          {picks.size > 0 && <Text size="xs" c="dimmed">To add: {[...new Set([...picks.values()].map((r) => label.get(r) ?? r))].join(', ')}.</Text>}
          <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!picks.size} onClick={save}>Add {picks.size || ''}</Button></Group>
        </Stack>
      )}
    </DetailModal>
  );
}

/* ---------- the side ---------- */

function EditModal({ c, onClose }: { c: Conn; onClose: () => void }) {
  const act = useAct('connections');
  const [title, setTitle] = useState(c.title);
  const [address, setAddress] = useState(c.address);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const body = { ...(title.trim() !== c.title ? { title: title.trim() } : {}), ...(address.trim() !== c.address ? { address: address.trim() } : {}), ...(token.trim() ? { token: token.trim() } : {}) };
  const save = async () => {
    setBusy(true);
    const ok = await act(() => api(`/connections/${c.id}`, { method: 'PATCH', body: JSON.stringify(body) }), 'Saved.');
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <DetailModal title="Edit details" onClose={onClose} size="min(560px, 94vw)">
      <Stack>
        <TextInput label="Name" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <TextInput label="Address" value={address} onChange={(e) => setAddress(e.currentTarget.value)} />
        <PasswordInput label="New token" description="Leave it empty to keep the saved one." value={token} onChange={(e) => setToken(e.currentTarget.value)} autoComplete="off" />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!title.trim() || !address.trim() || !Object.keys(body).length} onClick={save}>Save</Button></Group>
      </Stack>
    </DetailModal>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => <Group justify="space-between" wrap="nowrap" align="flex-start"><Text size="sm" c="dimmed">{label}</Text><Text size="sm" ta="right" component="div" style={{ overflowWrap: 'anywhere' }}>{children}</Text></Group>;

function Days({ days, color, what }: { days: Conn['days']; color: string; what: string }) {
  const top = Math.max(1, ...days.map((d) => d.count));
  const name = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <ul className="cn-days" style={{ '--c': color } as CSSProperties} aria-label={what}>
      {days.map((d) => <li key={d.date} title={`${name(d.date)}: ${d.count.toLocaleString()}`} aria-label={`${name(d.date)}: ${d.count}`}><i style={{ height: `${(d.count / top) * 100}%` }} /></li>)}
    </ul>
  );
}

// All of a calendar is read, so there is nothing to choose
function Meetings() {
  const q = useQuery({ queryKey: ['personal-data', 'lifelog-mode', '/connections/lifelog'], queryFn: () => api<{ mode: 'off' | 'write' }>('/connections/lifelog') });
  const { icon: I, title, to, color } = domainOf('lifelog');
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600} size="sm">Meetings that are over</Text>
        <Link to={to} className="cn-goes"><IconArrowRight size={16} color="var(--mantine-color-dimmed)" aria-label="goes to" /><I size={17} color={color} aria-hidden /><Text size="sm" component="span">{title}</Text></Link>
      </Group>
      <Text size="sm" c="dimmed">With title, start, end and place. All-day events and those you declined are left out. What you edit or delete in the lifelog stays that way.</Text>
      {q.data?.mode === 'off' && <Alert color="orange">Writing meetings to the lifelog is switched off in <Anchor component={Link} to="/settings/data" size="sm">Settings, Personal data</Anchor>.</Alert>}
    </Stack>
  );
}

export function Connection() {
  const { id } = useParams();
  const go = useNavigate();
  const [params, setParams] = useSearchParams();
  const act = useAct('connections');
  // The list also says what an item can be, and which tools the same app has
  const q = useQuery({ queryKey: ['connections', 'all'], queryFn: () => api<ConnectionsData>('/connections'), refetchInterval: 30000 });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [changing, setChanging] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const sources = useQuery({ queryKey: ['personal-data', 'sources'], queryFn: () => api<SourcesData>('/locations/sources') });
  const adding = params.get('add') === '1';
  const setAdding = (on: boolean) => setParams(on ? { add: '1' } : {}, { replace: true });

  if (!q.data) return q.error ? <Alert color="red">{q.error.message}</Alert> : <Skeleton h={320} />;
  const c = q.data.connections.find((x) => String(x.id) === id);
  if (!c) return <EmptyState action={<Button component={Link} to="/connections">All connections</Button>}>There is no such connection.</EmptyState>;
  const type = q.data.types.find((t) => t.type === c.type);
  const roles = type?.roles ?? [];
  const tools = toolsOf(c, q.data.tools);
  const look = lookOf(c.type);
  const calendar = isCalendar(c);
  const state = stateOf(c);
  const sourceKey = sources.data?.sources.find((s) => s.source === c.type)?.key;
  const resumeData = async (id: number) => {
    await act(() => api(`/location-keys/${id}`, { method: 'PATCH', body: JSON.stringify({ paused: false }) }), 'Resumed.');
    q.refetch();
  };
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();

  const put = async (feeds: Choice[], done: string) => {
    setBusy(true);
    const ok = await act(() => api(`/connections/${c.id}/feeds`, { method: 'PUT', body: JSON.stringify({ feeds: feeds.map(choiceOf) }) }), done);
    setBusy(false);
    return ok;
  };
  // Switching on: a value has one source, so the first of the same kind stays and the others wait
  const set = (some: Feed[], on: boolean) => {
    const used = new Set(c.feeds.filter((f) => f.enabled).map((f) => f.role));
    const next = c.feeds.map((f) => {
      if (!some.some((s) => same(s, f)) || f.enabled === on) return f;
      if (on && !roles.find((r) => r.role === f.role)?.many) {
        if (used.has(f.role)) return f;
        used.add(f.role);
      }
      return { ...f, enabled: on };
    });
    if (next.every((f, i) => f.enabled === c.feeds[i].enabled)) { toast(`${some[0].label} comes from another item. Switch that off first.`, 'orange'); return; }
    put(next, on ? 'Switched on.' : 'Switched off.');
  };
  const test = async () => {
    setTesting(true);
    try { const r = await api<CalendarTest>(`/connections/${c.id}/test`, { method: 'POST' }); toast(calendar ? testText(r) : r.ok ? 'It answers, and the token works.' : r.error || 'It does not answer.', r.ok ? 'teal' : 'red'); } catch (e) { toast((e as Error).message, 'red'); }
    setTesting(false);
  };
  const remove = () => setAsk({
    title: `${calendar ? 'Remove' : 'Delete'} ${c.title}?`, body: calendar ? 'The hub forgets the link and stops reading. Its meetings stay in the lifelog.' : 'The hub forgets the address, the token and what was chosen, and stops reading. What it brought in stays.', confirm: calendar ? 'Remove' : 'Delete', danger: true,
    run: async () => { if (await act(() => api(`/connections/${c.id}`, { method: 'DELETE' }), calendar ? 'Removed. Its meetings stay.' : 'Deleted. The data stays.')) go('/connections'); },
  });

  return (
    <Stack>
      <Breadcrumbs><Anchor component={Link} to="/connections" size="sm" c="dimmed">Connections</Anchor><Text size="sm" c="dimmed">{c.title}</Text></Breadcrumbs>
      <Group justify="space-between">
        <Group wrap="nowrap">
          <AppIcon {...look} size={56} />
          <div><Title order={2} fz={26}>{c.title}</Title><Text size="sm" c="dimmed" role="status"><Dot tone={state.tone} />{c.status === 'connected' && !c.source_paused && !calendar ? (c.live ? 'connected, changes arrive live' : 'connected') : state.text}</Text></div>
        </Group>
        <Button variant="default" onClick={() => act(() => api(`/connections/${c.id}/${c.paused ? 'resume' : 'pause'}`, { method: 'POST' }), c.paused ? 'Resumed.' : calendar ? 'Paused. Meetings that end meanwhile are not added later.' : 'Paused. What happens meanwhile is not fetched later.')}>{c.paused ? 'Resume' : 'Pause'}</Button>
      </Group>
      {c.error && <Alert color={c.status === 'refused' ? 'red' : 'orange'}>{c.error}</Alert>}
      {sources.data?.sources.some((s) => s.source === c.type) && <QuietAlert quiet={sources.data.quiet} />}
      {c.source_paused && <Alert color="orange">Its data is paused, so nothing is stored. {sourceKey && <Button size="compact-sm" variant="default" ml="xs" onClick={() => resumeData(sourceKey.id)}>Resume</Button>}</Alert>}
      <div className="cn-one">
        <SectionCard h="auto" title="What it brings in, and where it goes" action={!calendar && <Button size="xs" variant="default" disabled={!type} onClick={() => setAdding(true)}>Add</Button>}>
          {calendar && <Meetings />}
          {!calendar && c.feeds.length === 0 && <EmptyState h={140}>Nothing chosen yet. Press Add to see what there is.</EmptyState>}
          {groupsOf(c.feeds).map((g) => <GroupRow key={g.key} g={g} busy={busy} onSet={set} onRemove={(f) => put(c.feeds.filter((x) => !same(x, f)), 'Taken off the list. Its data stays.')} />)}
        </SectionCard>
        <Stack>
          <SectionCard h="auto" title="Connection">
            <Stack gap="xs">
              <Fact label={calendar ? 'Read from' : 'Address'}>{c.address.startsWith('http:') && <div>inside your network</div>}<Text size="xs" c="dimmed" component="span">{c.address}</Text></Fact>
              <Fact label={calendar ? 'Private link' : 'Token'}>{c.has_token ? 'saved, never shown' : 'missing'}</Fact>
              <Fact label="Changes">{c.live ? 'live' : c.every_seconds ? `read ${every(c.every_seconds)}` : 'read on a schedule'}</Fact>
              {calendar && <Fact label="Last read">{c.last_connected_at ? ago(c.last_connected_at) : 'not yet'}</Fact>}
              {calendar && <Fact label="Last meeting ended">{c.last_value_at ? ago(c.last_value_at) : 'none yet'}</Fact>}
              <Fact label="Last break">{c.last_break_at && c.last_break_at > weekAgo ? ago(c.last_break_at) : 'none this week'}</Fact>
              <Group gap="xs" mt="xs">
                <Button size="xs" variant="default" loading={testing} onClick={test}>Test</Button>
                <Button size="xs" variant="default" onClick={() => setChanging(true)}>Edit details</Button>
                <Button size="xs" variant="subtle" color="red" onClick={remove}>{calendar ? 'Remove' : 'Delete'}</Button>
              </Group>
            </Stack>
          </SectionCard>
          <SectionCard h="auto" title="Last 7 days"><Days days={c.days} color={look.color} what={calendar ? 'Meetings per day' : 'Values received per day'} /><Text size="xs" c="dimmed" mt="xs">{calendar ? 'meetings per day' : 'values received per day'}</Text></SectionCard>
          {tools && (
            <Card component={Link} to={`/connections/tools/${tools.id}`} className="trip-card">
              <Group justify="space-between" wrap="nowrap"><div><Text fw={600}>Tools for agents</Text><Text size="xs" c="dimmed">{tools.allowed} allowed</Text></div><IconChevronRight size={18} aria-hidden /></Group>
            </Card>
          )}
        </Stack>
      </div>
      {adding && type && !calendar && <AddItems c={c} roles={roles} onClose={() => setAdding(false)} onSave={(more) => put([...c.feeds, ...more], `${more.length} added. The hub now reads what the app still has.`)} />}
      {changing && (calendar ? <EditCalendar c={c} onClose={() => setChanging(false)} /> : <EditModal c={c} onClose={() => setChanging(false)} />)}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
