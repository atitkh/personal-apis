import { Alert, Card, Loader, SimpleGrid, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

type Overview = Record<string, unknown>;

// Raw tiles for stage 1a: the first few top-level keys of GET /admin/api/overview, shown as returned.
export function Overview() {
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/overview') });
  if (q.isLoading) return <Loader />;
  if (q.isError) return <Alert color="red">{(q.error as Error).message}</Alert>;
  const entries = Object.entries(q.data ?? {}).slice(0, 3);
  return (
    <>
      <Title order={3} mb="md">Overview</Title>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        {entries.map(([k, v]) => (
          <Card key={k} withBorder>
            <Text size="xs" tt="uppercase" c="dimmed">{k}</Text>
            <Text size="sm" ff="monospace" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {typeof v === 'object' ? JSON.stringify(v, null, 1).slice(0, 400) : String(v)}
            </Text>
          </Card>
        ))}
      </SimpleGrid>
    </>
  );
}
