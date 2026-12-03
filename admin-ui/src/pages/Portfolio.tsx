import { Alert, Anchor, Badge, Group, SimpleGrid, Skeleton, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconChecklist, IconFileText, IconFileTypePdf, IconList, IconPhoto, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { when } from '../components/records';
import { EmptyState, PageHeader, SectionCard, StatCard } from '../components/ui';

interface Files { count: number; bytes: number }
interface Data {
  updatedAt: string; entryCount: number; missingPages: (string | number)[]; orphanPages: (string | number)[];
  files: { pages: Files; images: Files; pdfs: Files };
  rows: { id: string | number; title: string; category?: string; date?: string; hasPage?: boolean; pageExists?: boolean }[];
  catalog?: { name: string; projects: number; published: number; highlights: number }[];
}
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function Portfolio() {
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['portfolio'], queryFn: () => api<Data>('/portfolio') });
  const p = q.data;
  const filter = params.get('q') ?? '';
  const needle = filter.trim().toLowerCase();
  const shown = p?.rows.filter((r) => `${r.id} ${r.title} ${r.category}`.toLowerCase().includes(needle)) ?? [];
  const todo = p ? [
    ...p.missingPages.map((id) => `Write the detail page for "${p.rows.find((r) => String(r.id) === String(id))?.title ?? id}": md/${id}.md does not exist. Add the file, or remove "more" from entry ${id}.`),
    ...p.orphanPages.map((id) => `Page ${id}.md has no entry in atit.json. Add an entry with id ${id}, or delete the file.`),
  ] : [];
  return (
    <Stack>
      <PageHeader title="Portfolio" description={`Counts the portfolio file (atit.json) and its files only. Projects publish from the Projects page.${p ? ` File last edited ${when(p.updatedAt)}.` : ''}`} />
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      {!p ? !q.error && <Skeleton h={200} /> : <>
        <SimpleGrid cols={{ base: 2, md: 5 }}>
          <StatCard icon={IconList} label="Entries" value={p.entryCount} detail={`${p.rows.filter((r) => r.hasPage).length} with a detail page`} />
          <StatCard icon={IconFileText} label="Detail pages" value={p.files.pages.count} detail={size(p.files.pages.bytes)} />
          <StatCard icon={IconPhoto} label="Images" value={p.files.images.count} detail={size(p.files.images.bytes)} />
          <StatCard icon={IconFileTypePdf} label="PDFs" value={p.files.pdfs.count} detail={size(p.files.pdfs.bytes)} />
          <StatCard icon={IconChecklist} label="To do" value={todo.length} detail={todo.length ? 'see below' : 'nothing to fix'} />
        </SimpleGrid>
        <SectionCard title="To do">{todo.length ? <Stack gap={4}>{todo.map((t) => <Text key={t} size="sm">{t}</Text>)}</Stack> : <EmptyState h={80}>Nothing to fix.</EmptyState>}</SectionCard>
        <SectionCard title="Categories" description="The public filter bar follows this list, edited on the Projects page." action={<Anchor component={Link} to="/projects" size="sm">Manage categories</Anchor>}>
          {!p.catalog?.length ? <Text size="sm" c="dimmed">No categories yet.</Text> : <Stack gap={4}>{p.catalog.map((c) => (
            <Group key={c.name} justify="space-between">
              <Text size="sm"><b>{c.name}</b> · {c.published} published projects, {c.highlights} entries in the file{c.projects > c.published ? `, ${c.projects - c.published} private` : ''}</Text>
              <Badge variant="light" color={c.published || c.highlights ? 'teal' : 'gray'}>{c.published || c.highlights ? 'On the public bar' : 'Not on the public bar'}</Badge>
            </Group>
          ))}</Stack>}
        </SectionCard>
        <SectionCard title="Entries">
          <TextInput mb="sm" aria-label="Filter entries" placeholder="Filter by id, title or category" leftSection={<IconSearch size={16} />} value={filter} onChange={(e) => setParams(e.currentTarget.value ? { q: e.currentTarget.value } : {}, { replace: true })} />
          {!shown.length ? <EmptyState>Nothing matches.</EmptyState> : (
            <Table.ScrollContainer minWidth={600}>
              <Table>
                <Table.Thead><Table.Tr>{['Id', 'Title', 'Category', 'Date', 'Detail page'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
                <Table.Tbody>{shown.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>{r.id}</Table.Td><Table.Td>{r.title}</Table.Td><Table.Td>{r.category || 'None'}</Table.Td><Table.Td>{r.date}</Table.Td>
                    <Table.Td>{r.hasPage ? <Badge variant="light" color={r.pageExists ? 'teal' : 'orange'}>{r.pageExists ? 'Page' : 'Missing'}</Badge> : <Text size="sm" c="dimmed">None</Text>}</Table.Td>
                  </Table.Tr>
                ))}</Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </SectionCard>
      </>}
    </Stack>
  );
}
