import { BarChart, LineChart } from '@mantine/charts';
import { Badge, Group, SimpleGrid, Text, ThemeIcon, Timeline } from '@mantine/core';
import { IconBattery, IconCar, IconDroplet, IconEngine, IconShieldCheck, IconSteeringWheel, IconTool, IconWash, IconCircleDot } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { SectionCard } from '../components/ui';

export interface Segment { date: string; mpg: number; distance: number; gallons: number }
export interface Month { month: string; fuel: number; service: number }
interface Due { service_id: number; category: string; next_due_miles: number | null; next_due_date: string | null }
interface Job { id: number; date: string; miles: number | null; category: string; shop: string | null; cost: number | null; parts?: string | null }

const words = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', year: '2-digit' });
const ICONS: Record<string, [typeof IconTool, string]> = { oil: [IconDroplet, 'yellow'], tires: [IconCircleDot, 'gray'], brakes: [IconCar, 'red'], alignment: [IconSteeringWheel, 'indigo'], battery: [IconBattery, 'lime'], fluids: [IconDroplet, 'cyan'], filters: [IconEngine, 'grape'], inspection: [IconShieldCheck, 'teal'], registration: [IconShieldCheck, 'blue'], repair: [IconTool, 'orange'], wash: [IconWash, 'cyan'] };
const bullet = (category: string) => { const [Icon, color] = ICONS[category] ?? [IconTool, 'gray']; return <ThemeIcon size={22} radius="xl" variant="light" color={color}><Icon size={13} /></ThemeIcon>; };
const Quiet = ({ children }: { children: string }) => <Text size="sm" c="dimmed">{children}</Text>;

// MPG between full fills, and what was spent each month.
export function Charts({ segments, months }: { segments: Segment[]; months: Month[] }) {
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="sm">
      <SectionCard title="Fuel economy" description="Miles per gallon, full fill to full fill">
        {segments.length < 2 ? <Quiet>The chart starts after three full fill-ups.</Quiet> : (
          <LineChart h={220} data={segments.slice(-30).map((s) => ({ date: s.date.slice(5), MPG: s.mpg }))} dataKey="date" series={[{ name: 'MPG', color: 'teal.6' }]} curveType="monotone" yAxisProps={{ width: 36, domain: ['auto', 'auto'] }} />
        )}
      </SectionCard>
      <SectionCard title="Spend by month" description="Fuel in blue, service in orange">
        {!months.length ? <Quiet>Nothing spent yet.</Quiet> : (
          <BarChart h={220} type="stacked" data={months.slice(-12).map((m) => ({ month: monthName(m.month), Fuel: m.fuel, Service: m.service }))} dataKey="month"
            series={[{ name: 'Fuel', color: 'brand.6' }, { name: 'Service', color: 'orange.6' }]} valueFormatter={(v) => `$${v.toLocaleString()}`} yAxisProps={{ width: 48 }} />
        )}
      </SectionCard>
    </SimpleGrid>
  );
}

// What is coming, then what was done, newest first.
export function ServiceTimeline({ vehicleId, upcoming, dueText }: { vehicleId: number; upcoming: Due[]; dueText: (d: any) => string }) {
  const list = useQuery({ queryKey: ['vehicles', 'log', vehicleId, 'service'], queryFn: () => api<{ entries: Job[] }>(`/vehicles/${vehicleId}/service?limit=200`) });
  const done = (list.data?.entries ?? []).slice(0, 12);
  return (
    <SectionCard title="Maintenance timeline" h="auto">
      {!done.length && !upcoming.length ? <Quiet>No service logged yet.</Quiet> : (
        <Timeline active={done.length - 1} reverseActive bulletSize={24} lineWidth={2}>
          {upcoming.map((d) => (
            <Timeline.Item key={`next-${d.service_id}`} bullet={bullet(d.category)} title={`${words(d.category)} due`} lineVariant="dashed">
              <Text size="xs" c="dimmed">{dueText(d)}</Text>
            </Timeline.Item>
          ))}
          {done.map((j) => (
            <Timeline.Item key={j.id} bullet={bullet(j.category)} title={words(j.category)}>
              <Text size="xs" c="dimmed">{[j.date, j.miles != null ? `${j.miles.toLocaleString()} mi` : null].filter(Boolean).join(' · ')}</Text>
              <Group gap={4} mt={2}>
                {j.cost != null && <Badge size="sm" variant="light">${j.cost.toLocaleString()}</Badge>}
                {j.shop && <Badge size="sm" variant="outline" color="gray" tt="none">{j.shop}</Badge>}
                {j.parts && <Badge size="sm" variant="outline" color="gray" tt="none">{j.parts}</Badge>}
              </Group>
            </Timeline.Item>
          ))}
        </Timeline>
      )}
    </SectionCard>
  );
}
