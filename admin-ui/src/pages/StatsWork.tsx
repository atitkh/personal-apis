import { Anchor, Badge, Box, Card, Grid, Group, ScrollArea, SimpleGrid, Stack, Text } from '@mantine/core';
import { BarChart } from '@mantine/charts';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { SectionCard } from '../components/ui';
import { Change, Figure, Legend, none, num, shortDate } from './StatsParts';

interface Count { shipped: number; decision: number; blocker: number; entries: number; projects: number }
export interface WorkStats {
  bucket: string; count: Count; previous: Count | null; all_projects: number; tasks_done: number;
  grid: { labels: string[]; projects: { slug: string; title: string; total: number; values: number[] }[]; more: number };
  by_type: { bucket: string; labels: string[]; series: { name: string; values: number[] }[] };
  papers: { total: number; by_status: Record<string, number>; current: { slug: string; title: string; status: string; deadline: string | null }[] } | null;
}

const TYPES: [string, string, string][] = [['shipped', 'Shipped', 'teal.6'], ['decision', 'Decided', 'brand.5'], ['blocker', 'Blocked', 'orange.5']];
const STAGES = ['idea', 'drafting', 'submitted', 'revision', 'accepted', 'published'];
const word = (s: string) => s[0].toUpperCase() + s.slice(1);
const label = (bucket: string, l: string) => (bucket === 'month' ? new Date(`${l}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' }) : shortDate(l));

function ProjectGrid({ work }: { work: WorkStats }) {
  const { labels, projects, more } = work.grid;
  const most = Math.max(1, ...projects.flatMap((p) => p.values));
  const every = Math.max(1, Math.ceil(labels.length / 6));
  const cell = labels.length > 60 ? 7 : labels.length > 40 ? 11 : 16;
  return (
    <ScrollArea type="auto" offsetScrollbars="x">
      <Box style={{ display: 'grid', gridTemplateColumns: `minmax(110px, 180px) repeat(${labels.length}, minmax(${cell}px, 1fr)) 44px`, gap: labels.length > 60 ? 2 : 4, alignItems: 'center' }}>
        {projects.map((p) => (
          <Fragment key={p.slug}>
            <Anchor component={Link} to={`/projects/${p.slug}`} size="sm" c="inherit" truncate title={p.title} pr={8}>{p.title}</Anchor>
            {p.values.map((v, i) => {
              const text = `${p.title}, ${work.bucket === 'week' ? 'week of ' : ''}${label(work.bucket, labels[i])}: ${v} ${v === 1 ? 'entry' : 'entries'}`;
              return <Box key={labels[i]} h={24} title={text} style={{ borderRadius: 4, background: v ? 'var(--mantine-color-brand-5)' : 'var(--mantine-color-default-hover)', opacity: v ? 0.25 + 0.75 * Math.sqrt(v / most) : 1 }} />;
            })}
            <Text size="sm" ta="right">{num(p.total)}</Text>
          </Fragment>
        ))}
        <span />
        {labels.map((l, i) => <Text key={l} size="xs" c="dimmed" style={{ whiteSpace: 'nowrap', overflow: 'visible', width: 0 }}>{i % every === 0 && i < labels.length - every / 2 ? label(work.bucket, l) : ''}</Text>)}
        <span />
      </Box>
      {more > 0 && <Text size="xs" c="dimmed" mt={6}>And {more} more {more === 1 ? 'project' : 'projects'}.</Text>}
    </ScrollArea>
  );
}

export function StatsWork({ work, days }: { work: (WorkStats & { skipped?: unknown; error?: string }) | undefined; days: string }) {
  if (!work || work.skipped || work.error) return <Card>{none(work?.error ? `Could not work this out: ${work.error}` : 'Projects are turned off.')}</Card>;
  const { count: c, previous: b, papers } = work;
  const { labels, series, bucket } = work.by_type;
  const all = days === 'all time';
  const change = (now: number, before?: number) => (all ? 'all time' : <Change now={now} before={before} days={days} />);
  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Figure label="Shipped" value={num(c.shipped)} detail={change(c.shipped, b?.shipped)} />
        <Figure label="Decisions" value={num(c.decision)} detail={change(c.decision, b?.decision)} />
        <Figure label="Projects touched" value={num(c.projects)} detail={`of ${work.all_projects} projects`} />
        <Figure label="Agent tasks done" value={num(work.tasks_done)} detail={all ? 'all time' : `in the last ${days}`} />
      </SimpleGrid>
      <SectionCard title="Where your work went" description={`Project log entries per ${work.bucket}, brighter means more`} h="auto" action={<Anchor component={Link} to="/projects" size="sm">Projects</Anchor>}>
        {work.grid.projects.length ? <ProjectGrid work={work} /> : none('No log entries in this range.')}
      </SectionCard>
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <SectionCard title="Shipped, decided and blocked" description={bucket === 'month' ? 'By month' : 'By week starting'}>
            <BarChart h={230} type="stacked" dataKey="label" tickLine="none" barProps={{ maxBarSize: 34 }} yAxisProps={{ allowDecimals: false, width: 34 }}
              data={labels.map((l, i) => ({ label: label(bucket, l), ...Object.fromEntries(TYPES.map(([key, name]) => [name, series.find((s) => s.name === key)?.values[i] ?? 0])) }))}
              series={TYPES.map(([, name, color]) => ({ name, color }))} />
            <Box mt="sm"><Legend items={TYPES.map(([, name, color]) => [name, color])} /></Box>
          </SectionCard>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 5 }}>
          <SectionCard title="Papers" description={papers ? `${papers.total} in all${papers.by_status.archived ? `, ${papers.by_status.archived} archived` : ''}` : undefined} action={<Anchor component={Link} to="/papers" size="sm">Papers</Anchor>}>
            {!papers ? none('Papers are turned off.') : (
              <>
                <SimpleGrid cols={{ base: 3, xs: 6, lg: 3, xl: 6 }} spacing={8}>
                  {STAGES.map((s) => {
                    const n = papers.by_status[s] ?? 0;
                    return (
                      <Box key={s} py="xs" ta="center" style={{ borderRadius: 'var(--mantine-radius-md)', background: n ? 'var(--mantine-color-brand-light)' : 'var(--mantine-color-default-hover)' }}>
                        <Text fz={22} fw={700} lh={1.2} c={n ? undefined : 'dimmed'}>{n}</Text>
                        <Text fz={11} c="dimmed">{word(s)}</Text>
                      </Box>
                    );
                  })}
                </SimpleGrid>
                {papers.current.map((p, i) => (
                  <Group key={p.slug} wrap="nowrap" gap="sm" py={8} mt={i ? 0 : 'sm'} style={i ? { borderTop: '1px solid var(--app-border)' } : undefined}>
                    <Anchor component={Link} to={`/papers/${p.slug}`} size="sm" c="inherit" truncate style={{ flex: 1, minWidth: 0 }}>{p.title}</Anchor>
                    <Badge variant="light" color="gray" tt="none">{p.status}</Badge>
                  </Group>
                ))}
              </>
            )}
          </SectionCard>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}
