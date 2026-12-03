import { Alert, Button, Group, PasswordInput, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Actions, SectionCard } from '../components/ui';

interface SearchData {
  settings: { enabled: boolean; include_lifelog: boolean; base_url: string | null; model: string | null; has_api_key: boolean };
  status: { enabled: boolean; indexed: number; total: number; last_run: string | null; model: string | null; last_error: string | null; domains: { title: string; indexed: number; total: number }[] };
}

export function SettingsSearch() {
  const query = useQuery({ queryKey: ['search-settings'], queryFn: () => api<SearchData>('/search/settings') });
  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the search settings.'}</Alert>;
  return <SearchForm data={query.data} />;
}

function SearchForm({ data: { settings: s, status: st } }: { data: SearchData }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(s.enabled);
  const [lifelog, setLifelog] = useState(s.include_lifelog);
  const [url, setUrl] = useState('');
  const [model, setModel] = useState(s.model || '');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    setResult(null);
    try { await fn(); } catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setBusy(''); }
  };
  const reload = () => client.invalidateQueries({ queryKey: ['search-settings'] });
  const save = () => run('save', async () => {
    const body = { model: model.trim(), enabled, include_lifelog: lifelog, ...(url.trim() && { base_url: url.trim() }), ...(key && { api_key: key }) };
    await api('/search/settings', { method: 'PUT', body: JSON.stringify(body) });
    setUrl('');
    setKey('');
    await reload();
    notifications.show({ color: 'green', message: 'Search settings saved' });
  });
  const test = () => run('test', async () => {
    const r = await api<{ dim: number; ms: number }>('/search/test', { method: 'POST', body: '{}' });
    setResult({ ok: true, text: `Works: ${r.dim} numbers per text, ${r.ms} ms. (Tests the saved settings: save first.)` });
  });
  const reindex = () => run('reindex', async () => {
    await api('/search/reindex', { method: 'POST', body: '{}' });
    await reload();
    notifications.show({ color: 'green', message: 'Rebuilding the index' });
  });

  return (
    <SectionCard h="auto" title="Search" description={<>Keyword search always works. Turn this on to also find records by meaning ("airline seat" finds "aisle"). The hub sends each record's title and notes (never references, amounts, addresses or raw lifelog lines) to the address below, so use a local model server for private data.</>}>
      <Stack>
        <Switch label="Semantic search" checked={enabled} onChange={(e) => setEnabled(e.currentTarget.checked)} />
        <TextInput label="Embeddings address" value={url} onChange={(e) => setUrl(e.currentTarget.value)} autoComplete="off" spellCheck={false}
          placeholder={s.base_url ? `${s.base_url} (saved; type to replace)` : 'http://172.23.0.1:11434/v1'}
          description="An OpenAI-compatible base URL (it gets /embeddings added), for example Ollama at http://172.23.0.1:11434/v1. Private network addresses are fine." />
        <TextInput label="Model" value={model} onChange={(e) => setModel(e.currentTarget.value)} placeholder="mxbai-embed-large" autoComplete="off" spellCheck={false}
          description="The embedding model name on that server, for example mxbai-embed-large. Changing it rebuilds the index." />
        <PasswordInput label="Key" value={key} onChange={(e) => setKey(e.currentTarget.value)} placeholder={s.has_api_key ? 'Saved. Type to replace it.' : 'Optional'} autoComplete="off"
          description="Only if the server needs one. It is stored and never shown again." />
        <Switch label="Include lifelog episodes" checked={lifelog} onChange={(e) => setLifelog(e.currentTarget.checked)}
          description="Off by default: lifelog is the most sensitive domain. Raw lifelog lines are never embedded." />
        {result && <Alert color={result.ok ? 'green' : 'red'}>{result.text}</Alert>}
        <Actions>
          <Button loading={busy === 'save'} onClick={save}>Save</Button>
          <Button variant="default" loading={busy === 'test'} onClick={test}>Test connection</Button>
          <Button variant="default" loading={busy === 'reindex'} onClick={reindex}>Rebuild index</Button>
        </Actions>
        <Title order={6}>Index</Title>
        <Text size="sm" c="dimmed">{st.enabled ? `${st.indexed} of ${st.total} records${st.last_run ? `, last run ${new Date(st.last_run).toLocaleString()}` : ''}${st.model ? `, model ${st.model}` : ''}.` : 'Off.'}</Text>
        {st.last_error && <Text size="sm" c="red">Last error: {st.last_error}</Text>}
        {st.domains.map((d) => <Group key={d.title} justify="space-between"><Text size="sm">{d.title}</Text><Text size="sm" c="dimmed">{d.indexed} of {d.total} indexed</Text></Group>)}
      </Stack>
    </SectionCard>
  );
}
