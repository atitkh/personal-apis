import { Alert, Badge, Card, Group, List, Skeleton, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

interface DomainInfo {
  name: string;
  title: string;
  enabled: boolean;
  records: number | null;
  label?: string;
  mcpMode?: string;
}
interface BackupFacts {
  count: number;
  newest: { modifiedAt: string } | null;
  error: string | null;
  enabled: boolean;
  everyHours: number;
}
interface OverviewData {
  backups: BackupFacts;
  domains: DomainInfo[];
  keys: { active: number; revoked: number; lastUsedAt: string | null };
  agents: { calls24h: number };
  portfolio: { entryCount: number; problems: number };
}
type Severity = 'urgent' | 'attention' | 'info';
interface BriefingItem {
  id: string;
  domain: string;
  severity: Severity;
  text: string;
}
interface Briefing {
  attention: BriefingItem[];
}
interface ActivityEvent {
  id: number;
  at: string;
  actor: string | null;
  action: string;
}
interface ActivityData {
  events: ActivityEvent[];
}

const REFRESH = 30_000;
const SEVERITY_COLOR: Record<Severity, string> = { urgent: 'red', attention: 'yellow', info: 'blue' };

function useLive<T>(key: string, path: string) {
  return useQuery({ queryKey: [key], queryFn: () => api<T>(path), refetchInterval: REFRESH });
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function backupStatus(b: BackupFacts): { text: string; color: string } {
  if (b.error) return { text: 'Failing', color: 'red' };
  if (!b.enabled) return { text: 'Off', color: 'yellow' };
  if (!b.newest) return { text: 'None yet', color: 'yellow' };
  const stale = Date.now() - Date.parse(b.newest.modifiedAt) > Math.max(36, b.everyHours * 1.5) * 3600_000;
  return stale ? { text: 'Stale', color: 'yellow' } : { text: 'OK', color: 'green' };
}

function Stat({ label, value, detail, color }: { label: string; value: string; detail?: string; color?: string }) {
  return (
    <Card withBorder padding="sm">
      <Text size="xs" tt="uppercase" c="dimmed">{label}</Text>
      <Text size="xl" fw={600} c={color}>{value}</Text>
      {detail && <Text size="xs" c="dimmed">{detail}</Text>}
    </Card>
  );
}

function Failure({ what, error }: { what: string; error: unknown }) {
  return <Alert color="red" title={`Could not load ${what}`}>{(error as Error).message}</Alert>;
}

function Stats() {
  const q = useLive<OverviewData>('overview', '/overview');
  if (q.isError) return <Failure what="the overview" error={q.error} />;
  if (!q.data) {
    return (
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} h={78} />)}
      </SimpleGrid>
    );
  }
  const o = q.data;
  const bk = backupStatus(o.backups);
  const withRecords = o.domains.filter((d) => d.records != null);
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Stat label="Backups" value={bk.text} color={bk.color} detail={`${o.backups.count} kept`} />
        <Stat label="Agent calls, 24 h" value={o.agents.calls24h.toLocaleString()} />
        <Stat label="API keys" value={String(o.keys.active)} detail={`${o.keys.revoked} revoked`} />
        <Stat label="Portfolio" value={String(o.portfolio.entryCount)} detail={o.portfolio.problems ? `${o.portfolio.problems} need a look` : 'no problems'} color={o.portfolio.problems ? 'yellow' : undefined} />
      </SimpleGrid>
      <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }}>
        {withRecords.map((d) => (
          <Stat key={d.name} label={d.title} value={(d.records ?? 0).toLocaleString()} detail={d.enabled ? d.label : 'paused'} />
        ))}
      </SimpleGrid>
    </Stack>
  );
}

function Attention() {
  const q = useLive<Briefing>('briefing', '/briefing?days=14');
  return (
    <Card withBorder>
      <Title order={5} mb="xs">Needs attention</Title>
      {q.isError ? <Failure what="attention items" error={q.error} /> : !q.data ? (
        <Skeleton h={90} />
      ) : q.data.attention.length === 0 ? (
        <Text c="dimmed" size="sm">Nothing needs you.</Text>
      ) : (
        <Stack gap={6}>
          {q.data.attention.map((i) => (
            <Group key={i.id} gap="xs" wrap="nowrap" align="flex-start">
              <Badge color={SEVERITY_COLOR[i.severity] ?? 'gray'} variant="light" w={86}>{i.severity}</Badge>
              <Text size="sm" style={{ flex: 1 }}>{i.text}</Text>
              <Text size="xs" c="dimmed">{i.domain}</Text>
            </Group>
          ))}
        </Stack>
      )}
    </Card>
  );
}

function Recent() {
  const q = useLive<ActivityData>('activity-recent', '/activity?limit=10');
  return (
    <Card withBorder>
      <Title order={5} mb="xs">Recent activity</Title>
      {q.isError ? <Failure what="activity" error={q.error} /> : !q.data ? (
        <Skeleton h={120} />
      ) : q.data.events.length === 0 ? (
        <Text c="dimmed" size="sm">No activity yet.</Text>
      ) : (
        <List listStyleType="none" spacing={4}>
          {q.data.events.map((e) => (
            <List.Item key={e.id}>
              <Group gap="xs" wrap="nowrap">
                <Text size="sm" ff="monospace">{e.action}</Text>
                <Text size="sm" c="dimmed" style={{ flex: 1 }}>{e.actor ?? ''}</Text>
                <Text size="xs" c="dimmed">{ago(e.at)}</Text>
              </Group>
            </List.Item>
          ))}
        </List>
      )}
    </Card>
  );
}

export function Overview() {
  return (
    <Stack gap="md">
      <Stats />
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Attention />
        <Recent />
      </SimpleGrid>
    </Stack>
  );
}
