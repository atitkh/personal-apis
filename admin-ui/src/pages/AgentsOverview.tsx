// The first tab of the Agents page: what every agent does now, and who worked on what over a day, a week or a month.
import { Card, Group, Skeleton, Text } from '@mantine/core';
import { IconRobot } from '@tabler/icons-react';
import { Link } from 'react-router-dom';
import { agentColour, AgentFace } from '../components/AgentFace';
import { EmptyState, SectionCard } from '../components/ui';
import { Agent, Board, changesOf, faceOf, isLive, NOT_MEASURED, nowWords, pastWords, Range, sinceWords, spanWords, time, useBoard, useRange } from './agentsBoard';
import { DayLane, Dates, DaysLane, Hours, KindsOfWork, LaneLegend, laneWords, Problem, ProjectBars, RangeTitle, SpanPicker } from './agentsBoardParts';
import './agentsBoard.css';

function AgentCard({ a, range, now, to }: { a: Agent; range: Range; now: number; to: string }) {
  const live = isLive(range);
  return (
    <Card component={Link} to={to} padding="md" className="ab-card">
      <AgentFace colour={a.colour} {...faceOf(a, live, now)} />
      <div>
        <Text fw={600} fz={18} truncate>{a.name}</Text>
        <Text size="xs" c="dimmed" lineClamp={2}>{live ? nowWords(a, range, now) : pastWords(a)}</Text>
      </div>
      <div className="ab-time">
        {a.minutes === null ? <>
          <Text fw={600}>{changesOf(a.changes)}</Text>
          <Text size="xs" c="dimmed">{NOT_MEASURED}</Text>
        </> : <>
          <Text fw={600} fz={18}>{time(a.minutes)}</Text>
          <Text size="xs" className="ab-with">{time(a.with_atit_minutes ?? 0)} with you</Text>
        </>}
      </div>
    </Card>
  );
}

export function AgentsOverview() {
  const { span, date, query } = useRange();
  const q = useBoard<Board>('', span, date);
  const b = q.data;
  if (!b) return q.error ? <Problem error={q.error} /> : <Skeleton h={420} />;
  const { range, now, agents } = b;
  const since = sinceWords(b.signals_since, range);
  const most = Math.max(1, ...agents.flatMap((a) => (a.days ?? []).map((d) => d.minutes ?? 0)));
  const daysWords = (a: Agent) => `${a.name}, ${spanWords(range)}: ${a.minutes === null ? `${NOT_MEASURED}, ${changesOf(a.changes)}` : `${time(a.minutes)}, ${time(a.with_atit_minutes ?? 0)} with you`}.`;
  return (
    <div className="ab" data-old={q.isPlaceholderData ? '' : undefined}>
      {q.error && <Problem error={q.error} />}
      <Group justify="space-between" gap="sm"><RangeTitle range={range} /><SpanPicker range={range} /></Group>
      {!agents.length ? <Card><EmptyState icon={IconRobot}>No agent has worked with the hub yet.</EmptyState></Card> : <>
        <div className="ab-cards">{agents.map((a) => <AgentCard key={a.key} a={a} range={range} now={now} to={`/agents/${encodeURIComponent(a.key)}${query(range.span, date)}`} />)}</div>
        {since && <Text size="sm" c="dimmed">{since}</Text>}
        <SectionCard h="auto" title={{ day: 'The day', week: 'The week', month: 'The month' }[range.span]}>
          <Group mb="md" mt={-6}><LaneLegend span={range.span} points={agents.some((a) => a.minutes === null)} /></Group>
          {agents.map((a) => (a.lane
            ? <DayLane key={a.key} name={a.name} words={laneWords(a.name, a, a.lane, range)} lane={a.lane} range={range} now={now} />
            : <DaysLane key={a.key} name={a.name} colour={agentColour(a.colour)} words={daysWords(a)} days={a.days ?? []} most={most} range={range} />))}
          {range.span === 'day' ? <Hours range={range} named /> : <Dates range={range} named query={query} />}
        </SectionCard>
        <div className="ab-halves" style={{ alignItems: 'stretch' }}>
          <SectionCard title="Time per project"><ProjectBars projects={b.projects} /></SectionCard>
          <SectionCard title="What kind of work"><KindsOfWork kinds={b.kinds} /></SectionCard>
        </div>
      </>}
    </div>
  );
}
