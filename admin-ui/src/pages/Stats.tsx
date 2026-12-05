import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { IconActivity, IconCalendarDue, IconNotebook, IconPlane, IconRobot, IconTopologyStar3 } from '@tabler/icons-react';
import { Alert, Anchor, Chip, Group, ScrollArea, SimpleGrid, Skeleton, Stack, Text, Tooltip } from '@mantine/core';
import { BarChart, DonutChart, LineChart } from '@mantine/charts';
import { api } from '../api';
import { PageHeader, SectionCard, StatCard } from '../components/ui';
import { recordPath } from '../shell/links';

type Off = { skipped?: boolean; error?: string };
type Series = { labels: string[]; series: { name: string; values: number[]; cumulative: number[] }[] };
interface Sections {
  totals?: Off & { domains: { name: string; records: number | null }[] };
  lifelog?: Off & { episodes: number; observations: number; kinds: { kind: string; episodes: number }[]; episodes_by_kind: Series; heatmap: { values: number[][] }; top_places: { place: string; minutes: number; episodes: number }[] };
  flights?: Off & { flights: number; distance_km: number; hours: number; cancelled: number; airports: number; countries: number; airlines: number; per_year: { year: string; flights: number; distance_km: number }[]; top_airports: { iata: string; city?: string; visits: number }[]; top_airlines: { iata: string; name?: string; flights: number }[] };
  trips?: Off & { trips: number; per_year: { year: string; trips: number; nights: number }[]; by_kind: { kind: string; trips: number }[] };
  deadlines?: Off & { active: number; by_window: { urgent: number; attention: number; later: number; done: number }; by_kind: { kind: string; active: number }[]; cost: { currencies: string[]; items: number; total_cents: Record<string, number>; months: { month: string; cents: Record<string, number> }[] } };
  digests?: Off & { days: { day: string; chars: number | null }[]; present: number; total: number; avg_chars: number };
  graph?: Off & { entities_by_kind?: { kind: string; entities: number }[]; links_by_rel?: { rel: string; links: number }[]; growth: Series & { bucket: string }; top_connected?: { domain: string; id: string | number; title: string; degree: number; date?: string }[] };
  search?: Off & { enabled: boolean; indexed: number; total: number; model?: string; last_error?: unknown; domains: { title: string; indexed: number; total: number }[] };
  agents?: Off & { calls: number; failed: number; by_key: Series };
}
interface Data { from?: string; to?: string; bucket: string; sections: Sections }

const RANGES: [string, string][] = [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All time']];
const COLORS = ['brand.5', 'teal.5', 'grape.5', 'orange.5', 'cyan.5', 'pink.5', 'lime.6', 'gray.5'];
const color = (i: number) => COLORS[i % COLORS.length];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const num = (n?: number) => Number(n || 0).toLocaleString();
const sum = (a: number[]) => a.reduce((s, v) => s + (v || 0), 0);
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const hourText = (h: number) => `${String(h).padStart(2, '0')}:00`;
const busiest = (values: number[][]) => {
  let best = [0, 0, 0];
  values.forEach((row, r) => row.forEach((n, c) => { if (n > best[2]) best = [r, c, n]; }));
  return best[2] ? `Busiest: ${WEEKDAYS[best[0]]} around ${hourText(best[1])}.` : '';
};
const noon = (day: string) => new Date(`${day}T12:00:00`);
const dayText = (day: string) => noon(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const monthText = (m: string) => noon(`${m.slice(0, 7)}-01`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const bucketText = (bucket: string) => (l: string) => (bucket === 'month' ? monthText(l) : bucket === 'week' ? `Week of ${dayText(l)}` : dayText(l));
const money = (cents: number, cur: string) => {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${cur}`; }
};
const none = (text: string) => <Text size="sm" c="dimmed">{text}</Text>;
const ok = <T extends Off>(x: T | undefined): x is T => !!x && !x.skipped && !x.error;

// One card per section: a notice when the domain is off or failed, so the rest still draw.
function Section<T extends Off>({ sec, title, takeaway, children }: { sec: T | undefined; title: string; takeaway?: (s: T) => string | false | undefined; children: (s: T) => ReactNode }) {
  const line = ok(sec) && takeaway?.(sec);
  return (
    <SectionCard title={title} h="auto">
      {!sec ? none('No data.')
        : sec.skipped ? <Text size="sm" c="dimmed">Turned off. <Anchor component={Link} to="/agents?tab=access">Turn it on under Agents, Access</Anchor>.</Text>
        : sec.error ? <Text size="sm" c="red">Could not work this out: {sec.error}</Text>
        : <Stack gap="xs">{line && <Text size="sm" fw={500}>{line}</Text>}{children(sec)}</Stack>}
    </SectionCard>
  );
}

function Bars({ items, format = num, unit }: { items: { label: string; value: number }[]; format?: (v: number) => string; unit: string }) {
  return <BarChart h={Math.max(120, items.length * 30)} data={items} dataKey="label" orientation="vertical" series={[{ name: 'value', label: unit, color: 'brand.5' }]} valueFormatter={format} yAxisProps={{ width: 110 }} gridAxis="none" />;
}

function Stacked({ s, labelText, format = num }: { s: { labels: string[]; series: { name: string; values: number[] }[] }; labelText: (l: string) => string; format?: (v: number) => string }) {
  const data = s.labels.map((l, i) => ({ label: labelText(l), ...Object.fromEntries(s.series.map((x) => [x.name, x.values[i] || 0])) }));
  return <BarChart h={220} data={data} dataKey="label" type="stacked" withLegend valueFormatter={format} series={s.series.map((x, i) => ({ name: x.name, color: color(i) }))} />;
}

function Lines({ s, labelText, values }: { s: Series; labelText: (l: string) => string; values: 'values' | 'cumulative' }) {
  const data = s.labels.map((l, i) => ({ label: labelText(l), ...Object.fromEntries(s.series.map((x) => [x.name, x[values][i] || 0])) }));
  return <LineChart h={220} data={data} dataKey="label" withLegend withDots={false} series={s.series.map((x, i) => ({ name: x.name, color: color(i) }))} />;
}

function Donut({ items }: { items: { name: string; value: number }[] }) {
  return (
    <Group gap="md">
      <DonutChart size={130} thickness={18} data={items.map((x, i) => ({ ...x, color: color(i) }))} chartLabel={num(sum(items.map((x) => x.value)))} withTooltip />
      <Stack gap={2}>{items.map((x) => <Text key={x.name} size="xs">{x.name}: {num(x.value)}</Text>)}</Stack>
    </Group>
  );
}

function Heat({ rows, values, title }: { rows: string[]; values: (number | null)[][]; title: (r: number, c: number, v: number) => string }) {
  const max = Math.max(1, ...values.flat().map((v) => v || 0));
  const cols = values[0]?.length || 0;
  return (
    <ScrollArea type="auto">
      <div style={{ display: 'grid', gridTemplateColumns: `32px repeat(${cols}, minmax(10px, 1fr))`, gap: 2, paddingBottom: 6 }}>
        {values.map((row, r) => [
          <Text key={`l${r}`} size="10px" c="dimmed">{rows[r]}</Text>,
          ...row.map((v, c) => (v == null ? <span key={`${r}-${c}`} /> : (
            <Tooltip key={`${r}-${c}`} label={title(r, c, v)}>
              <span role="img" aria-label={title(r, c, v)} style={{ height: 12, borderRadius: 2, background: v ? 'var(--mantine-color-brand-5)' : 'var(--mantine-color-default-border)', opacity: v ? 0.25 + 0.75 * (v / max) : 1 }} />
            </Tooltip>
          ))),
        ])}
      </div>
    </ScrollArea>
  );
}

function digestGrid(days: { day: string; chars: number | null }[]) {
  const first = days[0].day;
  const lead = (noon(first).getDay() + 6) % 7;
  const values: (number | null)[][] = Array.from({ length: 7 }, () => Array(Math.ceil((lead + days.length) / 7)).fill(null));
  days.forEach((d, i) => { values[(lead + i) % 7][Math.floor((lead + i) / 7)] = d.chars ?? 0; });
  const dayAt = (r: number, c: number) => { const d = noon(first); d.setDate(d.getDate() + c * 7 + r - lead); return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
  return <Heat rows={['Mon', '', 'Wed', '', 'Fri', '', 'Sun']} values={values} title={(r, c, v) => `${dayAt(r, c)}: ${v ? `${num(v)} characters` : 'no digest'}`} />;
}

function Cards({ data, range }: { data: Data; range: string }) {
  const s = data.sections || {};
  const bt = bucketText(data.bucket);
  const words = range === 'all' ? 'in all' : `in the last ${RANGES.find(([id]) => id === range)![1]}`;
  const { lifelog: l, flights: f, deadlines: d, digests: g, agents: a, totals } = s;
  const total = (name: string) => (ok(totals) && totals.domains.find((x) => x.name === name)?.records) || 0;
  return (
    <>
      <SimpleGrid cols={{ base: 2, md: 3, xl: 6 }}>
        <StatCard icon={IconActivity} label="Lifelog episodes" value={ok(l) ? num(l.episodes) : '—'} detail={ok(l) ? `${num(l.observations)} observations, ${words}` : 'Lifelog off'} />
        <StatCard icon={IconPlane} label="Flights" value={ok(f) ? num(f.flights) : '—'} detail={ok(f) ? `${num(f.distance_km)} km, ${num(f.hours)} h in the air` : 'Flights off'} />
        <StatCard icon={IconCalendarDue} label="Deadlines" value={ok(d) ? num(d.active) : '—'} detail={ok(d) ? `${d.by_window.urgent} urgent, ${d.by_window.attention} soon` : 'Deadlines off'} />
        <StatCard icon={IconNotebook} label="Digest coverage" value={ok(g) && g.total ? `${Math.round((g.present / g.total) * 100)}%` : '—'} detail={ok(g) ? `${g.present} of ${g.total} days` : 'Digests off'} />
        <StatCard icon={IconTopologyStar3} label="Knowledge graph" value={num(total('links'))} detail={`links between ${num(total('entities'))} entities and ${num(total('notes'))} notes`} />
        <StatCard icon={IconRobot} label="Agent calls" value={ok(a) ? num(a.calls) : '—'} detail={ok(a) ? `${a.failed ? `${a.failed} failed, ` : ''}${words}` : ''} />
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Section sec={l} title="Lifelog episodes" takeaway={(x) => x.episodes > 0 && x.kinds[0] && `${plural(x.episodes, 'episode')} ${words}; mostly ${x.kinds[0].kind} (${Math.round((x.kinds[0].episodes / x.episodes) * 100)}%).`}>{(x) => (x.episodes ? <Stacked s={x.episodes_by_kind} labelText={bt} /> : none(`No episodes ${words}.`))}</Section>
        <Section sec={l} title="When things happen" takeaway={(x) => busiest(x.heatmap.values)}>{(x) => (x.episodes ? <Heat rows={WEEKDAYS} values={x.heatmap.values} title={(r, c, n) => `${WEEKDAYS[r]} ${String(c).padStart(2, '0')}:00: ${n} episodes`} /> : none('Nothing logged in this range.'))}</Section>
        <Section sec={l} title="Where time goes" takeaway={(x) => x.top_places.length > 0 && `Most time at ${x.top_places[0].place}.`}>{(x) => (x.top_places.length ? (
          <Stack gap="xs">
            <Bars unit="Minutes (or episodes)" items={x.top_places.map((p) => ({ label: p.place, value: p.minutes || p.episodes }))} />
            <Text size="xs" c="dimmed">By kind: {x.kinds.slice(0, 8).map((k) => `${k.kind} ${k.episodes}`).join(' · ')}</Text>
          </Stack>
        ) : none('No places on episodes in this range.'))}</Section>
        <Section sec={f} title="Flights per year" takeaway={(x) => { const best = [...x.per_year].sort((p, q) => q.flights - p.flights)[0]; return best && `${num(x.flights)} flown, ${num(x.distance_km)} km; busiest year ${best.year} (${best.flights}).${x.cancelled ? ` ${x.cancelled} cancelled.` : ''}`; }}>{(x) => (x.per_year.length ? (
          <Stack gap="xs">
            <Bars unit="Flights" items={x.per_year.map((y) => ({ label: String(y.year), value: y.flights }))} />
          </Stack>
        ) : none('No flights flown yet.'))}</Section>
        <Section sec={f} title="Top airports and airlines" takeaway={(x) => x.top_airports.length > 0 && `${plural(x.airports, 'airport')} in ${plural(x.countries, 'country', 'countries')}, ${plural(x.airlines, 'airline')}.`}>{(x) => (x.top_airports.length ? (
          <Stack gap="xs">
            <Bars unit="Visits" items={x.top_airports.map((p) => ({ label: p.iata, value: p.visits }))} />
            <Bars unit="Flights" items={x.top_airlines.map((p) => ({ label: p.name || p.iata, value: p.flights }))} />
          </Stack>
        ) : none('No flights flown yet.'))}</Section>
        <Section sec={s.trips} title="Trips per year" takeaway={(x) => x.trips > 0 && `${plural(x.trips, 'trip')}, ${num(sum(x.per_year.map((y) => y.nights)))} nights away.`}>{(x) => (x.trips ? (
          <Stack gap="xs">
            <Bars unit="Trips" items={x.per_year.map((y) => ({ label: String(y.year), value: y.trips }))} />
            <Donut items={x.by_kind.map((k) => ({ name: k.kind, value: k.trips }))} />
          </Stack>
        ) : none('No trips yet.'))}</Section>
        <Section sec={d} title="Recurring costs, next 12 months" takeaway={({ cost: c }) => c.currencies.length > 0 && `${c.currencies.map((cur) => money(c.total_cents[cur], cur)).join(' + ')} over 12 months (about ${c.currencies.map((cur) => money(c.total_cents[cur] / 12, cur)).join(' + ')} a month) from ${plural(c.items, 'item')}.`}>{({ cost: c }) => (c.currencies.length ? (
          <Stack gap="xs">
            {c.currencies.map((cur) => (
              <div key={cur}>
                <Text size="xs" c="dimmed">{cur}: {money(c.total_cents[cur], cur)} over 12 months, about {money(c.total_cents[cur] / 12, cur)} a month</Text>
                <Bars unit={cur} format={(v) => money(v, cur)} items={c.months.map((m) => ({ label: monthText(m.month), value: m.cents[cur] || 0 }))} />
              </div>
            ))}
          </Stack>
        ) : none('No recurring costs.'))}</Section>
        <Section sec={d} title="Deadlines" takeaway={(x) => x.active > 0 && `${x.by_window.urgent} urgent, ${x.by_window.attention} need attention, ${x.by_window.later} later; ${x.by_window.done} done.`}>{(x) => (x.active ? (
          <Stack gap="xs">
            <Donut items={x.by_kind.map((k) => ({ name: k.kind, value: k.active }))} />
          </Stack>
        ) : none('No active deadlines.'))}</Section>
        <Section sec={g} title="Daily digests" takeaway={(x) => x.days.length > 0 && `${x.present} of ${x.total} days have a digest (${x.total ? Math.round((x.present / x.total) * 100) : 0}%), ${num(x.avg_chars)} characters on average.`}>{(x) => (x.days.length ? (
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Darker means longer.</Text>
            {digestGrid(x.days)}
            <Anchor component={Link} to="/digests" size="sm">Open digests</Anchor>
          </Stack>
        ) : none('No days in range.'))}</Section>
        <Section sec={s.graph} title="Entities and links" takeaway={(x) => x.links_by_rel?.[0] && `Most links say "${x.links_by_rel[0].rel}" (${x.links_by_rel[0].links}).`}>{(x) => (
          <Stack gap="xs">
            {x.entities_by_kind?.length ? <Donut items={x.entities_by_kind.map((k) => ({ name: k.kind, value: k.entities }))} /> : none('No entities yet.')}
            {x.links_by_rel?.length ? <Bars unit="Links" items={x.links_by_rel.map((r) => ({ label: r.rel, value: r.links }))} /> : none(x.links_by_rel ? 'No links yet.' : 'Links are turned off.')}
          </Stack>
        )}</Section>
        <Section sec={s.graph} title="Growth" takeaway={(x) => x.growth.series.length > 0 && `Added ${x.growth.series.map((q) => `${sum(q.values)} ${q.name}`).join(' and ')} ${words}.`}>{(x) => (x.growth.series.some((q) => q.values.some(Boolean)) ? <Lines s={x.growth} values="cumulative" labelText={bucketText(x.growth.bucket)} /> : none('No notes or links yet.'))}</Section>
        <Section sec={s.graph} title="Most connected" takeaway={(x) => x.top_connected?.[0] && `${x.top_connected[0].title} has ${plural(x.top_connected[0].degree, 'link')}.`}>{(x) => (x.top_connected?.length ? (
          <Stack gap={4}>{x.top_connected.map((t) => (
            <Group key={`${t.domain}-${t.id}`} justify="space-between" wrap="nowrap">
              <Anchor component={Link} to={recordPath(t.domain, t.id, { date: t.date, title: t.title })} size="sm" truncate>{t.title}</Anchor>
              <Text size="xs" c="dimmed">{t.domain} · {t.degree}</Text>
            </Group>
          ))}</Stack>
        ) : none(x.top_connected ? 'Nothing is linked yet.' : 'Links are turned off.'))}</Section>
        <Section sec={s.search} title="Search index" takeaway={(x) => (x.enabled ? `${num(x.indexed)} of ${num(x.total)} records indexed (${x.total ? Math.round((x.indexed / x.total) * 100) : 0}%)${x.model ? ` with ${x.model}` : ''}.` : 'Semantic search is off; keyword search still works.')}>{(x) => (
          <Stack gap="xs">
            <Text size="xs" c="dimmed">{x.enabled ? `${num(x.indexed)} of ${num(x.total)} records indexed${x.model ? ` with ${x.model}` : ''}.` : 'Semantic search is off; keyword search still works.'}</Text>
            {x.domains.length ? <Bars unit="Indexed" format={(v) => `${v}%`} items={x.domains.map((q) => ({ label: q.title, value: q.total ? Math.round((q.indexed / q.total) * 100) : 0 }))} /> : none('Nothing to index.')}
            {x.last_error ? <Text size="xs" c="red">Last error: {typeof x.last_error === 'string' ? x.last_error : JSON.stringify(x.last_error)}</Text> : null}
          </Stack>
        )}</Section>
        <Section sec={a} title="Agent calls (MCP)" takeaway={(x) => { const top = x.by_key.series.map((q) => [q.name, sum(q.values)] as const).sort((p, q) => q[1] - p[1])[0]; return x.calls > 0 && top && `${plural(x.calls, 'call')} ${words}; most from ${top[0]} (${top[1]}).`; }}>{(x) => (x.calls ? (
          <Stack gap="xs">
            <Lines s={x.by_key} values="values" labelText={bt} />
            <Text size="xs" c="dimmed">REST calls on /hub are not logged per call, so only MCP calls are counted.</Text>
          </Stack>
        ) : none(`No agent calls ${words}.`))}</Section>
      </SimpleGrid>
    </>
  );
}

export function Stats() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('range') ?? '90';
  const range = RANGES.some(([id]) => id === asked) ? asked : '90';
  const q = useQuery({ queryKey: ['stats', range], queryFn: () => api<Data>(`/stats?range=${range}`) });
  return (
    <Stack>
      <PageHeader title="Stats" description={`Your data as pictures.${q.data?.from && q.data.to ? ` ${dayText(q.data.from)} to ${dayText(q.data.to)}.` : ''}`} />
      <Chip.Group value={range} onChange={(v) => setParams(v === '90' ? {} : { range: v as string })}>
        <Group gap="xs" role="toolbar" aria-label="Range">{RANGES.map(([id, text]) => <Chip key={id} value={id} size="xs">{text}</Chip>)}</Group>
      </Chip.Group>
      {q.error && <Alert color="red">{q.error.message}</Alert>}
      {q.isLoading && <Skeleton h={400} />}
      {q.data && <Cards data={q.data} range={range} />}
    </Stack>
  );
}
