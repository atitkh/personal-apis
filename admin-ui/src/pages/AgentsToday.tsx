// The day of the agents on the main overview: the busiest ones, what each does now, its time and its lane. All of it is on the Agents page.
import { Anchor, Badge, Group, Skeleton, Text } from '@mantine/core';
import { Link } from 'react-router-dom';
import { AgentFace } from '../components/AgentFace';
import { SectionCard } from '../components/ui';
import { type Board, changesOf, faceOf, NOT_MEASURED, nowWords, time, useBoard } from './agentsBoard';
import { DayLane, Hours, LaneLegend, laneWords } from './agentsBoardParts';
import './agentsBoard.css';

const MOST = 4;

export function AgentsToday({ tasks }: { tasks?: { open: number; claimed: number; done: number } }) {
  const q = useBoard<Board>('', 'day', null);
  const b = q.data;
  const all = b?.agents.filter((a) => a.minutes || a.changes || a.tasks_finished || a.now) ?? [];
  // One at work now is always there
  const agents = [...all].sort((x, y) => Number(!!y.now) - Number(!!x.now)).slice(0, MOST).sort((x, y) => all.indexOf(x) - all.indexOf(y));
  return (
    <SectionCard h="auto" title="Agents today" action={(
      <Group gap="sm">
        {tasks && (
          <Group gap={6}>
            <Badge component={Link} to="/agent-tasks" variant="light" color={tasks.open ? 'blue' : 'gray'} tt="none" style={{ cursor: 'pointer' }}>{tasks.open} open</Badge>
            <Badge component={Link} to="/agent-tasks" variant="light" color={tasks.claimed ? 'teal' : 'gray'} tt="none" style={{ cursor: 'pointer' }}>{tasks.claimed} in progress</Badge>
          </Group>
        )}
        <Anchor component={Link} to="/agents" size="sm">All agents</Anchor>
      </Group>
    )}>
      {!b ? (q.isError ? <Text size="sm" c="dimmed">Could not be read just now.</Text> : <Skeleton h={180} />) : !agents.length ? <Text size="sm" c="dimmed">No agent has worked today.</Text> : (
        <div className="ab ab-today">
          {agents.map((a) => (
            <div key={a.key} className="ab-today-row">
              <Link to={`/agents/${encodeURIComponent(a.key)}`} className="ab-today-who">
                <AgentFace colour={a.colour} {...faceOf(a, true, b.now)} size={46} />
                <div>
                  <Text fw={600} size="sm" truncate>{a.name}</Text>
                  <Text size="xs" c="dimmed" lineClamp={2}>{nowWords(a, b.range, b.now)}</Text>
                </div>
                <div className="ab-today-time">
                  <Text fw={600} size="sm">{a.minutes === null ? changesOf(a.changes) : time(a.minutes)}</Text>
                  <Text size="xs" c={a.minutes === null ? 'dimmed' : undefined} className={a.minutes === null ? undefined : 'ab-with'}>{a.minutes === null ? NOT_MEASURED : `${time(a.with_atit_minutes ?? 0)} with you`}</Text>
                </div>
              </Link>
              {a.lane && <DayLane words={laneWords(a.name, a, a.lane, b.range)} lane={a.lane} range={b.range} now={b.now} />}
            </div>
          ))}
          <div className="ab-today-row"><LaneLegend span="day" points={agents.some((a) => a.minutes === null)} /><Hours range={b.range} /></div>
        </div>
      )}
    </SectionCard>
  );
}
