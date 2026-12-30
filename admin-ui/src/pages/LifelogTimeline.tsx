import { Anchor, Badge, Box, Button, Group, Text } from '@mantine/core';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { recordPath } from '../shell/links';
import { kindColorOf, NO_KIND } from './lifelogColors';

interface Ep { id: number; kind: string; title: string; start_at: string; end_at: string | null; place: string | null; status: string }
interface Finished { episode_id: number; id: number; title: string }

const hhmm = (iso: string, tz: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(11, 16);
const span = (ms: number) => {
  const m = Math.round(ms / 60000);
  if (m < 1) return '';
  const h = Math.floor(m / 60);
  return h ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
};

// The day's episodes in order on a rail: time on the left, a dot in the kind's colour, quiet spacers for the gaps between them.
export function LifelogTimeline({ episodes, finished, lineKinds, tz, onOpen }: { episodes: Ep[]; finished: Finished[]; lineKinds: string[]; tz: string; onOpen: (id: number) => void }) {
  const kinds = [...new Set([...episodes.map((e) => e.kind), ...lineKinds.map((k) => k || NO_KIND)])].sort();
  const sorted = [...episodes].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  let reach = 0;
  return (
    <Box role="list" aria-label="Episodes in time order">
      {sorted.map((e) => {
        const start = Date.parse(e.start_at);
        const end = e.end_at ? Date.parse(e.end_at) : start;
        const gap = reach && start - reach >= 30 * 60000 ? start - reach : 0;
        reach = Math.max(reach, end);
        const color = kindColorOf(kinds, e.kind);
        const cancelled = e.status === 'cancelled';
        const done = finished.filter((t) => t.episode_id === e.id);
        return (
          <Box key={e.id} role="listitem">
            {gap > 0 && (
              <Group gap="sm" wrap="nowrap" py={2}>
                <Box w={56} />
                <Box w={12} style={{ display: 'flex', justifyContent: 'center' }}><Box w={2} h={18} style={{ background: 'var(--mantine-color-default-border)' }} /></Box>
                <Text size="xs" c="dimmed" fs="italic">{span(gap)} with nothing recorded</Text>
              </Group>
            )}
            <Group gap="sm" wrap="nowrap" align="stretch" style={{ opacity: cancelled ? 0.55 : 1 }}>
              <Box w={56} ta="right" pt={2}>
                <Text size="sm" fw={600} lh={1.2}>{hhmm(e.start_at, tz)}</Text>
                {e.end_at && <Text size="xs" c="dimmed" lh={1.2}>{hhmm(e.end_at, tz)}</Text>}
              </Box>
              <Box w={12} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <Box w={12} h={12} mt={4} style={{ borderRadius: '50%', flex: 'none', background: `var(--mantine-color-${color}-6)` }} />
                <Box w={2} style={{ flex: 1, background: 'var(--mantine-color-default-border)' }} />
              </Box>
              <Group justify="space-between" wrap="nowrap" align="flex-start" style={{ flex: 1, minWidth: 0 }} pb="sm">
                <Box style={{ minWidth: 0 }}>
                  <Group gap={6}>
                    <Text size="sm" fw={500} td={cancelled ? 'line-through' : undefined}>{e.title}</Text>
                    <Badge size="xs" variant="light" color={color}>{e.kind}</Badge>
                    {cancelled && <Badge size="xs" color="gray">Cancelled</Badge>}
                  </Group>
                  <Text size="xs" c="dimmed">{[e.place, span(end - start)].filter(Boolean).join(' · ')}</Text>
                  {!!done.length && (
                    <Text size="xs">Finished: {done.map((t, i) => <Fragment key={t.id}>{i > 0 && ', '}<Anchor component={Link} to={recordPath('agent_tasks', t.id)} size="xs">{t.title}</Anchor></Fragment>)}</Text>
                  )}
                </Box>
                <Button size="compact-xs" variant="subtle" onClick={() => onOpen(e.id)}>Open</Button>
              </Group>
            </Group>
          </Box>
        );
      })}
    </Box>
  );
}
