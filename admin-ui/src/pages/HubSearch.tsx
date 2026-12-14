import { Alert, Anchor, Badge, Button, Card, Group, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { IconSearch } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, PageHeader, SectionCard } from '../components/ui';
import { recordPath } from '../shell/links';

interface Result { domain: string; id: string | number; title: string; date?: string; kind?: string; snippet?: string; match?: string }
interface Out { total: number; groups: { domain: string; title: string; count: number; results: Result[] }[]; semantic_error?: string }

// Search across every domain: /search?q=hong+kong
export function HubSearch() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const r = useQuery({ queryKey: ['hub-search', q], enabled: !!q, queryFn: () => api<Out>(`/search?q=${encodeURIComponent(q)}&per_domain=10`) });
  return (
    <Stack>
      <PageHeader title="Search" description="Look up anything across digests, deadlines, preferences, places, flights, trips, lifelog, entities, notes, wardrobe and the portfolio. Every word must appear." />
      <form onSubmit={(e) => { e.preventDefault(); setParams(text.trim() ? { q: text.trim() } : {}); }}>
        <Group wrap="nowrap">
          <TextInput style={{ flex: 1 }} type="search" autoFocus value={text} onChange={(e) => setText(e.currentTarget.value)} placeholder="Search every domain" leftSection={<IconSearch size={16} />} aria-label="Search every domain" />
          <Button type="submit">Search</Button>
        </Group>
      </form>
      {!q ? <EmptyState icon={IconSearch}>Type a few words. Results are grouped by domain.</EmptyState>
        : r.isLoading ? <Skeleton h={160} />
        : r.error ? <Alert color="red">{(r.error as Error).message}</Alert>
        : !r.data?.total ? <EmptyState icon={IconSearch}>Nothing found for "{q}". Try fewer or shorter words. Booking references, document numbers and addresses are never searched.</EmptyState>
        : <>
          {r.data.semantic_error && <Alert color="yellow">Meaning-based search is not available right now ({r.data.semantic_error}); showing keyword matches.</Alert>}
          {r.data.groups.map((g) => (
            <SectionCard key={g.domain} h="auto" title={`${g.title} (${g.count})`}>
              <Stack gap="sm">
                {g.results.map((x) => (
                  <Card key={`${x.domain}-${x.id}`} padding="xs" shadow="none" withBorder>
                    <Group gap="xs"><Anchor component={Link} to={recordPath(x.domain, x.id, { date: x.date, title: x.title })} fw={600}>{x.title}</Anchor>
                      {x.date && <Text size="xs" c="dimmed">{x.date}</Text>}{x.kind && <Badge variant="light" size="sm">{x.kind}</Badge>}
                      {x.match === 'semantic' && <Badge variant="outline" size="sm" title="Found by meaning, not by the exact words">by meaning</Badge>}</Group>
                    {x.snippet && <Text size="sm" c="dimmed">{x.snippet}</Text>}
                  </Card>
                ))}
              </Stack>
            </SectionCard>
          ))}
        </>}
    </Stack>
  );
}
