import { Alert, Anchor, Badge, Group, SimpleGrid, Skeleton, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { SectionCard } from '../components/ui';

interface Part { state: string; text?: string; fresh: boolean; since?: string; until?: string; title?: string; titles?: string[]; next?: { start: string; title?: string }; with?: { agent: string; project?: string }[] }
interface Now { time: { local: string; timezone: string; why: string }; busy?: Part; asleep?: Part; where?: Part; working_with_agent?: Part; trip?: Part }
interface NowData { enabled: boolean; read: Now; where: Now }

const PARTS: [Exclude<keyof Now, 'time'>, string][] = [['busy', 'Meeting'], ['asleep', 'Asleep or up'], ['working_with_agent', 'Working with an agent'], ['where', 'Where'], ['trip', 'Trip']];

function words(p: Part, tz: string) {
  const at = (iso: string) => new Date(iso).toLocaleString(undefined, { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return [
    p.state, p.title, p.titles?.join(', '), p.with?.map((w) => (w.project ? `${w.agent} (${w.project})` : w.agent)).join(', '),
    p.until && `until ${at(p.until)}`, p.since && `since ${at(p.since)}`,
    p.next && `next ${at(p.next.start)}${p.next.title ? `: ${p.next.title}` : ''}`, p.text,
  ].filter(Boolean).join(', ');
}

function Level({ title, scope, now }: { title: string; scope: string; now: Now }) {
  const line = (label: string, text: string, old = false) => (
    <div key={label}>
      <Group gap={6}><Text size="xs" c="dimmed">{label}</Text>{old && <Badge size="xs" variant="light" color="gray">not sure</Badge>}</Group>
      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{text}</Text>
    </div>
  );
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>{title} <Text span size="xs" c="dimmed">{scope}</Text></Text>
      {line('Local time', `${now.time.local}, ${now.time.timezone} (from ${now.time.why})`)}
      {PARTS.map(([key, label]) => { const p = now[key]; return p && line(label, words(p, now.time.timezone), !p.fresh); })}
    </Stack>
  );
}

// Both levels of the agent tool `now`, as they are at this moment.
export function NowCard() {
  const q = useQuery({ queryKey: ['now'], queryFn: () => api<NowData>('/now'), refetchInterval: 60_000 });
  return (
    <SectionCard h="auto" title="What agents see right now" description={<>You give each key and app a level under <Anchor component={Link} to="/agents?tab=access" size="xs">Agents, Access</Anchor>.</>}>
      {q.error ? <Alert color="red">{q.error.message}</Alert> : !q.data ? <Skeleton h={160} /> : !q.data.enabled ? <Text size="sm" c="dimmed">Now is switched off, so agents see nothing of it.</Text> : (
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Level title="Read" scope="now:read" now={q.data.read} />
          <Level title="Where" scope="now:where" now={q.data.where} />
        </SimpleGrid>
      )}
    </SectionCard>
  );
}
