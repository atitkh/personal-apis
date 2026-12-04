import { Alert, Button, Card, Center, Checkbox, Code, Fieldset, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';

interface Choice { scope: string; label: string; checked: boolean }
interface Pending { id: string; client: { name: string }; redirect: { host: string; uri: string }; choices: { read: Choice[]; write: Choice[] } }

// OAuth consent for /hub/mcp, same calls and wording as routes/admin/public/consent.js. The server still sends
// /authorize to the old page; this one opens at #/consent?req=<id>.
export function Consent() {
  const reqId = useSearchParams()[0].get('req') || '';
  const q = useQuery({ queryKey: ['consent', reqId], queryFn: () => api<Pending>(`/oauth/pending/${encodeURIComponent(reqId)}`), enabled: !!reqId, staleTime: Infinity });
  return (
    <Center component="main" mih="100dvh" p="md">
      <Card w="100%" maw={520} p="xl" withBorder>
        {!reqId ? <Stack><Title order={1} size="h3">Nothing to approve</Title><Text size="sm">This page opens when an app asks to connect to the hub.</Text></Stack>
          : q.error ? <Stack><Title order={1} size="h3">Cannot continue</Title><Text size="sm">{q.error.message}</Text></Stack>
            : q.data ? <Ask key={q.data.id} p={q.data} /> : <Skeleton h={240} />}
      </Card>
    </Center>
  );
}

function Ask({ p }: { p: Pending }) {
  const [picked, setPicked] = useState(() => [...p.choices.read, ...p.choices.write].filter((c) => c.checked).map((c) => c.scope));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { document.title = `Connect ${p.client.name} - Personal hub`; }, [p.client.name]);
  const answer = async (path: 'approve' | 'deny') => {
    setError('');
    setBusy(true);
    try {
      const out = await api<{ redirect: string }>(`/oauth/pending/${encodeURIComponent(p.id)}/${path}`, { method: 'POST', body: path === 'approve' ? JSON.stringify({ scopes: picked }) : undefined });
      window.location.assign(out.redirect);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const boxes = (list: Choice[]) => <Stack gap="xs">{list.map((c) => <Checkbox key={c.scope} value={c.scope} label={<>{c.label} <Code>{c.scope}</Code></>} />)}</Stack>;
  return (
    <Stack>
      <Title order={1} size="h3">Connect {p.client.name}?</Title>
      <Alert icon={<IconInfoCircle size={18} />} role="status">After you answer, the browser goes back to <strong>{p.redirect.host}</strong>. Approve only an app you just connected yourself.</Alert>
      <Text size="sm">Return address: <Code style={{ wordBreak: 'break-all' }}>{p.redirect.uri}</Code></Text>
      <Checkbox.Group value={picked} onChange={setPicked}>
        <Stack>
          <Fieldset legend="It may read">{boxes(p.choices.read)}</Fieldset>
          {p.choices.write.length > 0 && (
            <details>
              <summary>Allow changes (not ticked by default)</summary>
              <Text size="sm" c="dimmed" my="xs">Changes also need the domain's agent access set to Read and write on the overview.</Text>
              {boxes(p.choices.write)}
            </details>
          )}
        </Stack>
      </Checkbox.Group>
      {error && <Alert color="red" role="alert">{error}</Alert>}
      <Group justify="flex-end">
        <Button variant="default" disabled={busy} onClick={() => answer('deny')}>Decline</Button>
        <Button loading={busy} onClick={() => answer('approve')}>Approve</Button>
      </Group>
    </Stack>
  );
}
