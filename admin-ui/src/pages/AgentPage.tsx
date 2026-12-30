// One agent: what it does now, its time over a day, a week or a month by kind of work, its projects and its tasks.
import { Anchor, Badge, Button, Card, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import { CSSProperties, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AgentFace } from '../components/AgentFace';
import { EmptyState, SectionCard } from '../components/ui';
import {
  AgentBoard, alone, changesOf, dayOf, faceOf, isLive, KINDS, NOT_MEASURED, nowWords, pastWords, projectColour, Range, sinceWords, spanWords, Task, time, titleOf, useBoard, useRange,
} from './agentsBoard';
import { DayLane, dayTitle, Hours, KindsOfWork, LaneLegend, laneWords, Problem, RangeTitle, SpanPicker, tint } from './agentsBoardParts';
import { plural } from './healthDay';
import './agentsBoard.css';

const HEIGHT = 200, ROOM = 20; // of the columns, and what stays free above for the number
const FEW = 10; // tasks shown at first

function Totals({ d }: { d: AgentBoard }) {
  const a = d.agent;
  const when = spanWords(d.range);
  const items: [string, string, boolean?][] = [
    ...(a.minutes === null ? [[changesOf(a.changes), `${when}, ${NOT_MEASURED}`] as [string, string]] : [
      [time(a.minutes), `worked ${when}`], [time(a.with_atit_minutes ?? 0), 'with you', true], [time(alone(a)), 'on its own'],
    ] as [string, string, boolean?][]),
    [String(a.tasks_finished), a.tasks_finished === 1 ? 'task finished' : 'tasks finished'],
    ...(a.helper_minutes === null ? [] : [[time(a.helper_minutes), 'of it with helpers'] as [string, string]]),
  ];
  return (
    <Card><div className="ab-totals">
      {items.map(([value, label, green]) => <div key={label}><Text fz={26} fw={600} lh={1.2} className={green ? 'ab-with' : undefined}>{value}</Text><Text size="xs" c="dimmed">{label}</Text></div>)}
    </div></Card>
  );
}

// Hours, or changes for an agent whose time is not measured
function scale(most: number, timed: boolean) {
  const steps = timed ? [15, 30, 60, 120, 240, 360, 480] : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000];
  const step = steps.find((s) => most / s <= 3) ?? steps[steps.length - 1];
  const n = Math.max(1, Math.ceil(most / step));
  return Array.from({ length: n + 1 }, (_, i) => i * step);
}

function Days({ d }: { d: AgentBoard }) {
  const { query } = useRange();
  const days = d.days ?? [];
  const timed = d.agent.minutes !== null;
  const lines = scale(Math.max(0, ...days.map((x) => (timed ? x.minutes ?? 0 : x.changes))), timed);
  const top = lines[lines.length - 1];
  const px = (n: number) => (n / top) * (HEIGHT - ROOM);
  const week = d.range.span === 'week';
  const short = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`);
  return (
    <div className="ab-chart">
      {lines.map((n) => <div key={n} className="ab-grid" aria-hidden="true" style={{ top: HEIGHT - px(n) }}><span>{!timed ? n : n < 60 ? (n ? `${n} min` : '0 h') : `${n / 60} h`}</span></div>)}
      <div className="ab-days" data-span={d.range.span} style={{ '--h': `${HEIGHT}px`, position: 'relative' } as CSSProperties}>
        {days.map((x) => {
          const value = timed ? x.minutes : x.changes;
          const kinds = (x.kinds ?? []).filter((k) => k.minutes > 0).reverse();
          return (
            <Link key={x.date} className="ab-col" to={query('day', x.date)} title={dayTitle(x)} aria-label={dayTitle(x)}>
              {value ? <>
                {week && <span>{timed ? short(value) : value}</span>}
                {timed ? kinds.map((k) => <b key={k.kind} style={tint(KINDS[k.kind][1], { height: Math.max(2, px(k.minutes) - 1) })} />) : <b style={tint('var(--ab-none)', { height: px(value) })} />}
              </> : timed && value === null && x.changes ? <i /> : <b data-empty />}
            </Link>
          );
        })}
      </div>
      <div aria-hidden="true"><div className="ab-days ab-dates" data-span={d.range.span}>
        {d.range.days.map(({ date }) => <Text key={date} span fz={11} fw={date === d.range.today ? 700 : 400} c={date === d.range.today ? undefined : 'dimmed'}>
          {week ? new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' }) : Number(date.slice(8)) % 7 === 1 ? Number(date.slice(8)) : ''}
        </Text>)}
      </div></div>
    </div>
  );
}

function Projects({ d }: { d: AgentBoard }) {
  if (!d.projects.length) return <EmptyState h={140}>No work in a project here.</EmptyState>;
  return (
    <ul className="ab-list">
      {d.projects.map((p) => {
        const facts = [p.tasks_finished ? `${plural(p.tasks_finished, 'task')} finished` : '', p.pull_requests ? plural(p.pull_requests, 'pull request') : '', p.changes && p.minutes !== null ? plural(p.changes, 'change') : ''].filter(Boolean).join(', ');
        return (
          <li key={p.project?.slug ?? ''} className="ab-item">
            <Group justify="space-between" wrap="nowrap" gap="sm">
              <span className="ab-row"><span className="ab-swatch" style={tint(projectColour(p.project))} />
                {p.project ? <Anchor component={Link} to={`/projects/${p.project.slug}`} fw={600} size="sm" c="inherit" truncate>{p.project.title}</Anchor> : <Text fw={600} size="sm">{titleOf(null)}</Text>}
              </span>
              <Text size="sm" fw={600} style={{ flex: 'none' }}>{p.minutes === null ? changesOf(p.changes) : time(p.minutes)}</Text>
            </Group>
            <Stack gap={6} pl={20} mt={4}>
              {facts && <Text size="sm" c="dimmed">{facts}</Text>}
              {p.finished.slice(0, 3).map((t) => <Anchor key={t.id} component={Link} to={`/agent-tasks?id=${t.id}`} size="sm" lineClamp={1}>{t.title}</Anchor>)}
              {p.finished.length > 3 && <Text size="xs" c="dimmed">and {p.finished.length - 3} more, see Tasks</Text>}
              {p.folders.length > 0 && <Group gap={6}>{p.folders.map((f) => <Badge key={f} variant="light" color="gray" tt="none" fw={500}>{f}</Badge>)}</Group>}
            </Stack>
          </li>
        );
      })}
    </ul>
  );
}

const STATE = { claimed: ['now', 'var(--ab-3)'], blocked: ['blocked', 'var(--ab-4)'], next: ['next', 'var(--ab-0)'], finished: ['finished', 'var(--ab-none)'] } as const;
function Tasks({ tasks, range, now }: { tasks: Task[]; range: Range; now: number }) {
  const [all, setAll] = useState(false);
  if (!tasks.length) return <EmptyState h={140}>No tasks here.</EmptyState>;
  return <>
    <ul className="ab-list">
      {(all ? tasks : tasks.slice(0, FEW)).map((t) => (
        <li key={`${t.id} ${t.state}`} className="ab-item ab-row">
          <span className="ab-swatch" style={tint(STATE[t.state][1], { borderRadius: '50%' })} />
          <Anchor component={Link} to={`/agent-tasks?id=${t.id}`} size="sm" c="inherit" lineClamp={2} style={{ flex: 1 }}>{t.title}</Anchor>
          {t.pr && /^https?:/.test(t.pr.url) && <Anchor href={t.pr.url} target="_blank" rel="noreferrer" size="xs" aria-label={`Pull request ${t.pr.number}, ${t.pr.state}`}>#{t.pr.number}</Anchor>}
          <Text size="xs" c="dimmed" ta="right" style={{ flex: 'none' }}>{STATE[t.state][0]}{t.state === 'finished' && t.at ? ` ${dayOf(t.at, range, now)}` : ''}</Text>
        </li>
      ))}
    </ul>
    {tasks.length > FEW && <Button mt="xs" size="compact-sm" variant="subtle" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${tasks.length}`}</Button>}
  </>;
}

function Page({ agent }: { agent: string }) {
  const { span, date, query } = useRange();
  const q = useBoard<AgentBoard>(`/${encodeURIComponent(agent)}`, span, date);
  const d = q.data;
  if (!d) return q.error ? <Stack><Problem error={q.error} /><Anchor component={Link} to="/agents">All agents</Anchor></Stack> : <Skeleton h={520} />;
  const { range, now, agent: a } = d;
  const live = isLive(range);
  const since = sinceWords(a.since, range, a.name);
  return (
    <div className="ab" data-old={q.isPlaceholderData ? '' : undefined}>
      {q.error && <Problem error={q.error} />}
      <Anchor component={Link} to={`/agents${query(range.span, date)}`} size="sm" c="dimmed">All agents</Anchor>
      <Group justify="space-between" gap="md">
        <Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
          <AgentFace colour={a.colour} {...faceOf(a, live, now)} size={92} />
          <div style={{ minWidth: 0 }}>
            <Title order={2} fz={26} style={{ overflowWrap: 'anywhere' }}>{a.name}</Title>
            <Text size="sm" c="dimmed">{live ? nowWords(a, range, now, true) : pastWords(a)}</Text>
            <RangeTitle range={range} />
          </div>
        </Group>
        <SpanPicker range={range} />
      </Group>
      <Totals d={d} />
      {since && <Text size="sm" c="dimmed">{since}</Text>}
      <div className="ab-halves">
        <div className="ab-side">
          <SectionCard h="auto" title={{ day: 'The day', week: 'The week', month: 'The month' }[range.span]}>
            {d.lane ? <>
              <Group mb="md" mt={-6}><LaneLegend span="day" points={a.minutes === null} /></Group>
              <DayLane words={laneWords(a.name, a, d.lane, range)} lane={d.lane} range={range} now={now} />
              <Hours range={range} />
            </> : <>
              {a.minutes !== null && <div className="ab-legend" style={{ marginBottom: 16, marginTop: -6 }}>{Object.values(KINDS).map(([name, colour]) => <span key={name}><span className="ab-swatch" style={tint(colour)} />{name}</span>)}</div>}
              {a.minutes === null && <Text size="xs" c="dimmed" mb="md" mt={-6}>Changes per day</Text>}
              <Days d={d} />
            </>}
          </SectionCard>
          <SectionCard h="auto" title="Tasks"><Tasks tasks={d.tasks} range={range} now={now} /></SectionCard>
        </div>
        <div className="ab-side">
          <SectionCard h="auto" title="Projects"><Projects d={d} /></SectionCard>
          <SectionCard h="auto" title="What kind of work"><KindsOfWork kinds={d.kinds} /></SectionCard>
        </div>
      </div>
    </div>
  );
}

// Another agent is another page: nothing of the one before stays
export function AgentPage() {
  const { key = '' } = useParams();
  return <Page key={key} agent={key} />;
}
