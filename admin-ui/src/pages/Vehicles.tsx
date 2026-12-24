import { Alert, Anchor, Badge, Button, Card, Grid, Group, SegmentedControl, SimpleGrid, Skeleton, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { IconCar, IconChevronLeft, IconGasStation, IconGauge, IconPlus, IconTool } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { Linked } from '../components/notes';
import { Ask, ConfirmModal, toast, useAct, when } from '../components/records';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { Charts, Month, Segment, ServiceTimeline } from './VehicleCharts';
import { ServiceHistory } from './VehicleService';
import { CarPicture, Due, dueColor, Gauges, photoUrl, ShopSpecs, Stage } from './VehicleStage';
import { Field, LOG_FIELDS, Values, VForm } from './VehicleForms';

type Kind = 'fuel' | 'service' | 'odometer';
interface Summary { mpg: number | null; cost_per_mile: number | null; miles_tracked: number; spend: { fuel: number; service: number; total: number }; upcoming: Due[]; mpg_segments: Segment[]; by_month: Month[]; last_reading?: { date: string; actor: string } | null }
interface Vehicle { id: number; name: string; make?: string | null; model?: string | null; model_file?: string | null; model_credit?: string | null; year?: number | null; trim?: string | null; plate?: string | null; color?: string | null; purchase_date?: string | null; purchase_price?: number | null; notes?: string | null; specs: Record<string, string>; status: string; photo?: string | null; odometer: number | null; has_vin?: boolean; vin?: string | null; summary?: Summary; mpg?: number | null; spend?: number; upcoming?: Due[] }
interface Entry { id: number; date: string; miles: number | null; gallons?: number; total?: number | null; unit_price?: number | null; full_tank?: boolean; missed_previous?: boolean; station?: string | null; category?: string; shop?: string | null; cost?: number | null; parts?: string | null; next_due_miles?: number | null; next_due_date?: string | null; notes?: string | null; actor: string; warnings?: string[] }
interface Meta { categories: string[]; specs: string[] }
interface Proposal { id: number; kind: string; vehicle_id: number | null; log_kind: string | null; payload: Record<string, any>; reason: string | null; proposed_by: string; created_at: string; stale?: string | null }

const send = <T,>(method: string, path: string, body: object = {}) => api<T>(path, { method, body: JSON.stringify(body) });
const words = (s: string) => s.replace(/_/g, ' ');
const money = (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
const whole = (n: number) => `$${Math.round(n).toLocaleString()}`;
const miles = (n: number | null | undefined) => (n == null ? '-' : `${n.toLocaleString()} mi`);
const today = () => new Date().toLocaleDateString('sv-SE');
const title = (v: Vehicle) => [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');

export const dueText = (d: Due) => [
  d.miles_left != null ? (d.miles_left < 0 ? `${(-d.miles_left).toLocaleString()} mi overdue` : `in ${d.miles_left.toLocaleString()} mi`) : null,
  d.days_left != null ? (d.days_left < 0 ? `${-d.days_left} days overdue` : `in ${d.days_left} days`) : null,
].filter(Boolean).join(' or ') || [d.next_due_miles && miles(d.next_due_miles), d.next_due_date].filter(Boolean).join(' · ');

const PROFILE = (specs: string[], edit: boolean): Field[] => [
  { k: 'name', label: 'Name' }, { k: 'year', label: 'Year', type: 'number' }, { k: 'make', label: 'Make' }, { k: 'model', label: 'Model' }, { k: 'trim', label: 'Trim' }, { k: 'color', label: 'Colour' },
  { k: 'plate', label: 'License plate' }, { k: 'vin', label: 'VIN', help: 'Private: agents never see it.' }, { k: 'purchase_date', label: 'Bought on', type: 'date' }, { k: 'purchase_price', label: 'Price paid', type: 'number' },
  ...specs.map((k) => ({ k: `spec:${k}`, label: words(k).replace(/^./, (c) => c.toUpperCase()) })),
  ...(edit ? [{ k: 'status', label: 'Status', type: 'select' as const, options: ['active', 'retired'] }] : []),
  { k: 'notes', label: 'Notes', type: 'textarea', wide: true },
];
// Spec fields travel as one `specs` object; the server merges it.
const toProfile = (body: Record<string, unknown>) => {
  const specs = Object.fromEntries(Object.entries(body).filter(([k]) => k.startsWith('spec:')).map(([k, v]) => [k.slice(5), v]));
  const rest = Object.fromEntries(Object.entries(body).filter(([k]) => !k.startsWith('spec:')));
  return Object.keys(specs).length ? { ...rest, specs } : rest;
};
const values = (fields: Field[], source: Record<string, any>): Values => Object.fromEntries(fields.map((f) => [f.k, f.type === 'switch' ? !!source[f.k] : source[f.k] == null ? '' : String(source[f.k])]));

function VehicleWindow({ vehicle, meta, onClose }: { vehicle?: Vehicle; meta: Meta; onClose: () => void }) {
  const act = useAct('vehicles');
  const navigate = useNavigate();
  // The VIN is only fetched when the form is opened.
  const full = useQuery({ queryKey: ['vehicles', 'full', vehicle?.id], enabled: !!vehicle, gcTime: 0, queryFn: () => api<Vehicle>(`/vehicles/${vehicle!.id}?reference=1`) });
  const fields = PROFILE(meta.specs, !!vehicle);
  const source = full.data ? { ...full.data, ...Object.fromEntries(Object.entries(full.data.specs).map(([k, v]) => [`spec:${k}`, v])) } : {};
  return (
    <DetailModal title={vehicle ? `Edit ${vehicle.name}` : 'Add a vehicle'} onClose={onClose} size="min(760px, 94vw)">
      {vehicle && !full.data ? <Skeleton h={300} /> : (
        <VForm fields={fields} initial={values(fields, source)} create={!vehicle} submitLabel={vehicle ? 'Save changes' : 'Add vehicle'} onSave={async (body) => {
          const out = await send<Vehicle>(vehicle ? 'PATCH' : 'POST', vehicle ? `/vehicles/${vehicle.id}` : '/vehicles', toProfile(body));
          await act(async () => {}, vehicle ? 'Saved' : 'Vehicle added');
          onClose();
          if (!vehicle) navigate(`/vehicles/${out.id}`);
        }} />
      )}
    </DetailModal>
  );
}

function LogWindow({ vehicleId, kind, entry, meta, onClose }: { vehicleId: number; kind: Kind; entry?: Entry; meta: Meta; onClose: () => void }) {
  const act = useAct('vehicles');
  const fields = LOG_FIELDS[kind](meta.categories);
  const initial = entry ? values(fields, entry) : { ...values(fields, {}), date: today(), ...(kind === 'fuel' ? { full_tank: true } : {}), ...(kind === 'service' ? { category: 'oil' } : {}) };
  const name = { fuel: 'fill-up', service: 'service', odometer: 'mileage' }[kind];
  return (
    <DetailModal title={entry ? `Edit ${name}` : `Log ${name}`} onClose={onClose} size="min(640px, 94vw)">
      <VForm fields={fields} initial={initial} create={!entry} submitLabel={entry ? 'Save changes' : 'Save'} onSave={async (body) => {
        const out = await send<Entry>(entry ? 'PATCH' : 'POST', entry ? `/vehicles/log/${kind}/${entry.id}` : `/vehicles/${vehicleId}/${kind}`, body);
        await act(async () => {}, 'Saved');
        if (out.warnings?.length) toast(out.warnings.join(' '), 'yellow');
        onClose();
      }} />
    </DetailModal>
  );
}

const line = (kind: Kind, e: Entry) => (kind === 'fuel'
  ? { main: `${e.gallons} gal${e.total != null ? ` · ${money(e.total)}` : ''}`, sub: [miles(e.miles), e.station], tags: [e.full_tank ? 'full tank' : 'partial', e.missed_previous ? 'missed one before' : null] }
  : kind === 'service'
    ? { main: `${words(e.category!).replace(/^./, (c) => c.toUpperCase())}${e.cost != null ? ` · ${money(e.cost)}` : ''}`, sub: [miles(e.miles), e.shop, e.parts] }
    : { main: miles(e.miles), sub: [] });

function Log({ vehicleId, onEdit, onDelete }: { vehicleId: number; onEdit: (kind: Kind, e: Entry) => void; onDelete: (kind: Kind, e: Entry) => void }) {
  const [kind, setKind] = useState<Kind>('fuel');
  const [all, setAll] = useState(false);
  const list = useQuery({ queryKey: ['vehicles', 'log', vehicleId, kind], queryFn: () => api<{ entries: Entry[] }>(`/vehicles/${vehicleId}/${kind}?limit=200`) });
  const rows = list.data?.entries ?? [];
  return (
    <SectionCard title="Log" h="auto" action={<SegmentedControl size="xs" value={kind} onChange={(v) => { setKind(v as Kind); setAll(false); }} data={[{ value: 'fuel', label: 'Fuel' }, { value: 'service', label: 'Service' }, { value: 'odometer', label: 'Mileage' }]} />}>
      <Stack gap={0}>
        {list.error && <Text size="sm" c="red">{(list.error as Error).message}</Text>}
        {kind === 'service' && list.data && <ServiceHistory rows={rows as any} onEdit={(j) => onEdit('service', j as unknown as Entry)} onDelete={(j) => onDelete('service', j as unknown as Entry)} />}
        {kind !== 'service' && <>
        {list.data && !rows.length && <Text size="sm" c="dimmed">Nothing logged yet.</Text>}
        {(all ? rows : rows.slice(0, 5)).map((e, i) => {
          const l = line(kind, e);
          return (
            <Group key={e.id} justify="space-between" wrap="nowrap" align="flex-start" py={8} style={{ borderTop: i ? '1px solid var(--mantine-color-default-border)' : undefined }}>
              <div style={{ minWidth: 0 }}>
                <Group gap={6}><Text size="sm" fw={500}>{l.main}</Text>{((l as { tags?: (string | null)[] }).tags ?? []).filter(Boolean).map((t) => <Badge key={t!} size="xs" variant="light" color={t === 'full tank' ? 'teal' : 'orange'}>{t}</Badge>)}</Group>
                <Text size="xs" c="dimmed">{[e.date, ...l.sub, e.actor === 'admin' ? null : `by ${e.actor}`].filter((x) => x && x !== '-').join(' · ')}</Text>
                {e.notes && <Text size="xs" c="dimmed" lineClamp={2}>{e.notes}</Text>}
              </div>
              <Group gap={4} wrap="nowrap">
                <Button size="compact-xs" variant="subtle" onClick={() => onEdit(kind, e)}>Edit</Button>
                <Button size="compact-xs" variant="subtle" color="red" onClick={() => onDelete(kind, e)}>Delete</Button>
              </Group>
            </Group>
          );
        })}
        {rows.length > 5 && <Button mt="xs" size="compact-sm" variant="subtle" onClick={() => setAll((x) => !x)}>{all ? 'Show less' : `Show all ${rows.length}`}</Button>}
        </>}
      </Stack>
    </SectionCard>
  );
}

const PROPOSAL_TITLE: Record<string, string> = { add_vehicle: 'Add a vehicle', edit_vehicle: 'Change the vehicle', edit_log: 'Fix a log entry', delete_log: 'Delete a log entry' };
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${words(k)}: ${x}`).join(', ') : String(v));

function Suggestions() {
  const act = useAct('vehicles');
  const list = useQuery({ queryKey: ['vehicles', 'proposals'], queryFn: () => api<{ proposals: Proposal[] }>('/vehicles/proposals?status=pending') });
  const rows = list.data?.proposals ?? [];
  if (!rows.length) return null;
  return (
    <SectionCard title={`Waiting for you (${rows.length})`} h="auto">
      <Stack gap="sm">
        {rows.map((p) => (
          <Card key={p.id} withBorder padding="sm">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={600}>{PROPOSAL_TITLE[p.kind] ?? p.kind}{p.payload.name ? `: ${p.payload.name}` : ''}{p.log_kind ? ` (${p.log_kind === 'odometer' ? 'mileage' : p.log_kind}, ${p.payload.date})` : ''}</Text>
                {Object.entries(p.payload.changes ?? p.payload.fields ?? {}).map(([k, v]) => (
                  <Text key={k} size="sm">{words(k)}: {p.payload.before && <Text span c="dimmed" td="line-through">{show(p.payload.before[k])} </Text>}{show(v)}</Text>
                ))}
                <Text size="xs" c="dimmed">{p.reason ? `${p.reason} · ` : ''}by {p.proposed_by}, {when(p.created_at)}</Text>
                {p.stale && <Text size="xs" c="orange">{p.stale}</Text>}
              </div>
              <Group gap={4} wrap="nowrap">
                <Button size="compact-sm" disabled={!!p.stale} onClick={() => act(() => send('POST', `/vehicles/proposals/${p.id}/approve`), 'Approved')}>Approve</Button>
                <Button size="compact-sm" variant="default" onClick={() => act(() => send('POST', `/vehicles/proposals/${p.id}/reject`), 'Rejected')}>Reject</Button>
              </Group>
            </Group>
          </Card>
        ))}
      </Stack>
    </SectionCard>
  );
}

function Renewals({ id }: { id: number }) {
  const links = useQuery({ queryKey: ['links', 'vehicles', id], queryFn: () => api<{ links: { link_id: number; other: { domain: string; id: string; title: string; date?: string } }[] }>(`/links?domain=vehicles&id=${id}`) });
  const rows = (links.data?.links ?? []).filter((l) => l.other.domain === 'deadlines' && l.other.date).sort((a, b) => (a.other.date! < b.other.date! ? -1 : 1));
  if (!rows.length) return null;
  return (
    <SimpleGrid cols={{ base: 1, xs: rows.length > 1 ? 2 : 1 }} spacing="xs">
      {rows.map((l) => {
        const left = Math.round((Date.parse(l.other.date!) - Date.parse(today())) / 86400000);
        return (
          <Card key={l.link_id} component={Link} to={`/deadlines?id=${l.other.id}`} padding="sm" radius="md">
            <Text size="xs" c="dimmed">{l.other.title}</Text>
            <Text fw={700} size="xl" c={left < 0 ? 'red' : left <= 30 ? 'orange' : undefined} style={{ fontVariantNumeric: 'tabular-nums' }}>{left < 0 ? `${-left} days overdue` : `${left} days`}</Text>
            <Text size="xs" c="dimmed">due {l.other.date}</Text>
          </Card>
        );
      })}
    </SimpleGrid>
  );
}

function Detail({ id, meta, many, onAdd }: { id: number; meta: Meta; many: boolean; onAdd: () => void }) {
  const act = useAct('vehicles');
  const one = useQuery({ queryKey: ['vehicles', 'item', id], queryFn: () => api<Vehicle>(`/vehicles/${id}`) });
  const [log, setLog] = useState<{ kind: Kind; entry?: Entry } | null>(null);
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [reveal, setReveal] = useState(false);
  const full = useQuery({ queryKey: ['vehicles', 'full', id], enabled: reveal, gcTime: 0, queryFn: () => api<Vehicle>(`/vehicles/${id}?reference=1`) });
  if (one.error) return <Alert color="red">{(one.error as Error).message}</Alert>;
  const v = one.data;
  if (!v || !v.summary) return <Skeleton h={300} />;
  const s = v.summary;
  return (
    <Stack gap="md">
      <Group justify="space-between">
        {many ? <Anchor component={Link} to="/vehicles" size="sm"><Group gap={4}><IconChevronLeft size={14} />All vehicles</Group></Anchor> : <Text size="sm" c="dimmed">Vehicles</Text>}
        <Button variant="subtle" size="compact-sm" leftSection={<IconPlus size={14} />} onClick={onAdd}>Add vehicle</Button>
      </Group>
      <Stage name={v.name} subtitle={title(v)} color={v.color} plate={v.plate} retired={v.status === 'retired'} picture={<CarPicture key={v.id} id={v.id} name={v.name} photo={v.photo} model={v.model_file} credit={v.model_credit} />} actions={<>
        <Button leftSection={<IconGasStation size={16} />} onClick={() => setLog({ kind: 'fuel' })}>Fill-up</Button>
        <Button variant="light" leftSection={<IconTool size={16} />} onClick={() => setLog({ kind: 'service' })}>Service</Button>
        <Button variant="light" leftSection={<IconGauge size={16} />} onClick={() => setLog({ kind: 'odometer' })}>Mileage</Button>
        <Button variant="default" onClick={() => setEditing(true)}>Edit</Button>
      </>} />
      <Suggestions />
      <Gauges vehicleId={v.id} odometer={v.odometer} s={s} dueText={dueText} />
      <Grid gutter="sm" align="flex-start">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Stack gap="sm">
            <Charts segments={s.mpg_segments} months={s.by_month} />
            <Log vehicleId={v.id} onEdit={(kind, entry) => setLog({ kind, entry })} onDelete={(kind, e) => setAsk({
              title: 'Delete this entry?', body: `The ${kind === 'odometer' ? 'mileage reading' : kind === 'fuel' ? 'fill-up' : 'service record'} of ${e.date} leaves the log and the figures.`, confirm: 'Delete', danger: true,
              run: () => act(() => send('DELETE', `/vehicles/log/${kind}/${e.id}`), 'Deleted'),
            })} />
            <ServiceTimeline vehicleId={v.id} upcoming={s.upcoming} dueText={dueText} />
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Stack gap="sm">
            <Renewals id={v.id} />
            <SectionCard title="Shop reference" h="auto">
              <ShopSpecs specs={v.specs} notes={v.notes} hasVin={v.has_vin} vin={reveal ? full.data?.vin : null} onReveal={() => setReveal(true)} />
            </SectionCard>
            <Linked domain="vehicles" id={v.id} />
          </Stack>
        </Grid.Col>
      </Grid>
      {log && <LogWindow vehicleId={v.id} kind={log.kind} entry={log.entry} meta={meta} onClose={() => setLog(null)} />}
      {editing && <VehicleWindow vehicle={v} meta={meta} onClose={() => setEditing(false)} />}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}

export function Vehicles() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['vehicles', 'list'], queryFn: () => api<{ vehicles: Vehicle[] }>('/vehicles?status=all') });
  const meta = useQuery({ queryKey: ['vehicles', 'meta'], queryFn: () => api<Meta>('/vehicles/meta') });
  if (list.error) return <Alert color="red" title="Could not load vehicles">{(list.error as Error).message}</Alert>;
  if (!list.data || !meta.data) return <Skeleton h={300} />;
  const rows = list.data.vehicles;
  const picked = id && /^\d+$/.test(id) ? Number(id) : rows.length === 1 ? rows[0].id : null;
  const modal = adding && <VehicleWindow meta={meta.data} onClose={() => setAdding(false)} />;
  if (picked) {
    return (
      <Stack gap="md">
        <Detail key={picked} id={picked} meta={meta.data} many={rows.length > 1} onAdd={() => setAdding(true)} />
        {modal}
      </Stack>
    );
  }
  return (
    <Stack gap="md">
      <PageHeader title="Vehicles" description="Fill-ups, service and what is due next." actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>Add vehicle</Button>} />
      <Suggestions />
      {!rows.length ? (
        <Card><EmptyState icon={IconCar} action={<Button size="xs" onClick={() => setAdding(true)}>Add vehicle</Button>}>No vehicle yet. Add your car to start logging.</EmptyState></Card>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
          {rows.map((v) => (
            <Card key={v.id} padding="md" radius="md" className="project-card" style={{ cursor: 'pointer', '--accent': `var(--mantine-color-${v.status === 'retired' ? 'gray' : 'brand'}-6)` }} onClick={() => navigate(`/vehicles/${v.id}`)}>
              <Stack gap="xs">
                {v.photo && <img src={photoUrl(v.id, v.photo)} alt="" style={{ width: '100%', height: 130, objectFit: 'contain' }} />}
                <Group gap="sm" wrap="nowrap">
                  <ThemeIcon variant="light" size="lg" radius="md"><IconCar size={18} /></ThemeIcon>
                  <div style={{ minWidth: 0 }}><Title order={5}><Anchor component={Link} to={`/vehicles/${v.id}`} c="inherit" onClick={(e) => e.stopPropagation()}>{v.name}</Anchor></Title><Text size="xs" c="dimmed">{title(v) || 'No details yet'}</Text></div>
                </Group>
                <Text size="sm">{miles(v.odometer)}{v.mpg != null ? ` · ${v.mpg} MPG` : ''} · {money(v.spend)} spent</Text>
                <Group gap={4}>
                  {v.status === 'retired' && <Badge color="gray" size="sm">Retired</Badge>}
                  {(v.upcoming ?? []).slice(0, 2).map((d) => <Badge key={d.service_id} size="sm" variant="light" color={dueColor(d)} tt="none">{words(d.category)} {dueText(d)}</Badge>)}
                </Group>
              </Stack>
            </Card>
          ))}
        </SimpleGrid>
      )}
      {modal}
    </Stack>
  );
}
