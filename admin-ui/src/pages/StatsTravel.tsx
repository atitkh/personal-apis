import { Alert, Anchor, Box, Grid, Group, SegmentedControl, SimpleGrid, Skeleton, Stack, Text, Tooltip } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { SectionCard } from '../components/ui';
import type { MapData } from './FlightMap';
import { Figure, Legend, none, num, Ranked, shortDate } from './StatsParts';

const StatsMap = lazy(() => import('./StatsMap'));

interface Passport {
  flights: number; distance_km: number; hours: number; airports: number; countries: number; airlines: number; map: MapData;
  per_year: { year: string; flights: number }[]; top_airlines: { iata: string; name?: string | null; flights: number }[]; top_airports: { iata: string; city?: string | null; visits: number }[];
}
export interface TripStats { list: { id: number; title: string; kind: string; start: string; end: string }[]; running: string[] }

const EARTH_KM = 40075;
const KIND: Record<string, [string, string]> = { family: ['Family', 'brand.5'], conference: ['Conference', 'orange.5'], leisure: ['Leisure', 'teal.6'], research: ['Research', 'grape.5'], work: ['Work', 'cyan.6'], other: ['Other', 'gray.6'] };
const kindOf = (k: string) => KIND[k] ?? KIND.other;
const MONTHS = ['Jan', 'Mar', 'May', 'Jul', 'Sep', 'Nov'];

// One line per year, January to December, with a bar for each trip. A trip over New Year shows in both.
function Year({ year, trips }: { year: number; trips: TripStats['list'] }) {
  const from = Date.UTC(year, 0, 1), to = Date.UTC(year + 1, 0, 1);
  const at = (ms: number) => ((Math.min(Math.max(ms, from), to) - from) / (to - from)) * 100;
  return (
    <Group gap="sm" wrap="nowrap">
      <Text size="sm" c="dimmed" w={36}>{year}</Text>
      <Box pos="relative" h={28} style={{ flex: 1 }}>
        <Box pos="absolute" top={13} left={0} right={0} h={1} bg="var(--app-border)" />
        {trips.filter((t) => Date.parse(t.end) >= from && Date.parse(t.start) < to).map((t) => {
          const left = at(Date.parse(t.start)), width = at(Date.parse(t.end) + 86400000) - left;
          return (
            <Tooltip key={t.id} label={`${t.title}, ${shortDate(t.start)}${t.end !== t.start ? ` to ${shortDate(t.end)}` : ''}`}>
              <Box pos="absolute" top={6} h={16} miw={7} w={`${width}%`} bg={kindOf(t.kind)[1]} style={{ left: `min(${left}%, calc(100% - 7px))`, borderRadius: 4 }} />
            </Tooltip>
          );
        })}
      </Box>
    </Group>
  );
}

export function StatsTravel({ trips }: { trips: (TripStats & { skipped?: unknown; error?: string }) | undefined }) {
  const [year, setYear] = useState('');
  const all = useQuery({ queryKey: ['flights', 'stats', ''], queryFn: () => api<Passport>('/flights/stats') });
  const q = useQuery({ queryKey: ['flights', 'stats', year], queryFn: () => api<Passport>(`/flights/stats${year ? `?year=${year}` : ''}`), placeholderData: (old) => old });
  const f = q.data;
  if (q.isError && !f) return <Alert color="red" title="Could not load the flights">{(q.error as Error).message}</Alert>;
  if (!f) return <Skeleton h={600} radius="lg" />;
  const years = [...(all.data?.per_year ?? [])].map((y) => y.year).sort().reverse();
  const list = trips?.list ?? [];
  const firstYear = list.length ? Number(list[0].start.slice(0, 4)) : 0;
  const lastYear = Math.max(0, ...list.map((t) => Number(t.start.slice(0, 4))));
  const span = Array.from({ length: list.length ? lastYear - firstYear + 1 : 0 }, (_, i) => firstYear + i).slice(-8);
  const kinds = [...new Set(list.map((t) => (KIND[t.kind] ? t.kind : 'other')))];
  const running = trips?.running ?? [];
  const showsRunning = f.map.routes.some((r) => running.includes([r.a, r.b].sort().join('-')));
  return (
    <Stack gap="md">
      {years.length > 1 && <Group justify="flex-end"><SegmentedControl size="xs" aria-label="Year" value={year} onChange={setYear} data={[{ value: '', label: 'All time' }, ...years.slice(0, 5).map((y) => ({ value: y, label: y }))]} /></Group>}
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Figure label="Flights" value={num(f.flights)} detail={year ? `in ${year}` : [...f.per_year].reverse().slice(0, 2).map((y) => `${y.flights} in ${y.year}`).join(', ')} />
        <Figure label="Distance" value={`${num(f.distance_km)} km`} detail={`${(f.distance_km / EARTH_KM).toFixed(1)} times around the Earth`} />
        <Figure label="In the air" value={`${num(f.hours)} h`} detail={`${(f.hours / 24).toFixed(1)} days`} />
        <Figure label="Reached" value={`${f.airports} airports`} detail={`${f.countries} ${f.countries === 1 ? 'country' : 'countries'}, ${f.airlines} ${f.airlines === 1 ? 'airline' : 'airlines'}`} />
      </SimpleGrid>
      <SectionCard title={year ? `Where you flew in ${year}` : 'Everywhere you have flown'} description="Thicker line, flown more often. Bigger dot, visited more often." h="auto"
        action={<Legend items={showsRunning ? [['Flown', 'brand.5'], ['This trip', 'orange.5']] : [['Flown', 'brand.5']]} />}>
        {f.map.routes.length ? <Suspense fallback={<Skeleton h={380} />}><StatsMap data={f.map} running={running} /></Suspense> : none('No flights flown yet.')}
      </SectionCard>
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <SectionCard title="Trips through the year" action={<Anchor component={Link} to="/trips" size="sm">Trips</Anchor>}>
            {!trips || trips.skipped || trips.error ? none('Trips are turned off or could not be read.') : !span.length ? none('No trips yet.') : (
              <Stack gap={8}>
                {span.map((y) => <Year key={y} year={y} trips={list} />)}
                <Group gap="sm" wrap="nowrap"><Box w={36} /><Group gap={0} grow style={{ flex: 1 }}>{MONTHS.map((m) => <Text key={m} size="xs" c="dimmed">{m}</Text>)}</Group></Group>
                <Legend items={kinds.map((k) => kindOf(k))} />
              </Stack>
            )}
          </SectionCard>
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6, lg: 5 }}>
          <SectionCard title="Most used airlines" description={year ? `Flights in ${year}` : 'Flights, all time'}>
            {f.top_airlines.length ? <Ranked items={f.top_airlines.slice(0, 6).map((a) => ({ label: a.name || a.iata, value: a.flights }))} /> : none('No flights flown yet.')}
          </SectionCard>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}
