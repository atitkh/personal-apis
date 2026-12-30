import { Alert, Anchor, Button, Group, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Counts, Forget, ForgetModal, forgetDoomed, toLocal } from '../components/forgetRange';
import { Ask, ConfirmModal, DeleteModal, Doomed, toast, useAct } from '../components/records';
import { Actions, SectionCard } from '../components/ui';
import type { SourcesData } from './connectionsShared';

interface LifelogMode { mode: 'compare' | 'write' }

const num = (n: number) => n.toLocaleString();
const count = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

function LifelogSwitch() {
  // The comparison answers with the mode; one day is the least it takes.
  const query = useQuery({ queryKey: ['personal-data', 'lifelog-mode'], queryFn: () => api<LifelogMode>('/locations/compare?days=1') });
  const act = useAct('personal-data');
  const [ask, setAsk] = useState<Ask | null>(null);
  const data = query.data;
  const set = (mode: LifelogMode['mode']) => act(() => api('/locations/lifelog', { method: 'PUT', body: JSON.stringify({ mode }) }), mode === 'write' ? 'Writing is on' : 'Writing is off');
  if (!data) return query.error ? <Alert color="red">{query.error.message}</Alert> : <Skeleton h={50} />;
  return (
    <>
      <Switch
        label="Write visits and trips to the lifelog"
        description={`Finished visits and trips become lifelog entries. Now ${data.mode === 'write' ? 'on' : 'off'}.`}
        checked={data.mode === 'write'}
        onChange={(e) => (e.currentTarget.checked
          ? set('write')
          : setAsk({ title: 'Stop writing to the lifelog?', body: 'New visits and trips are then missing in the lifelog and the digest.', confirm: 'Switch off', danger: true, run: () => set('compare') }))}
      />
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

export function SettingsPersonalData() {
  const query = useQuery({ queryKey: ['personal-data', 'sources'], queryFn: () => api<SourcesData>('/locations/sources'), refetchInterval: 60000 });
  // As on the lifelog page: location points only go when all sources are forgotten, so only lifelog sources are offered.
  const lifelog = useQuery({ queryKey: ['lifelog', 'sources'], queryFn: () => api<{ sources: { label: string }[] }>('/lifelog/sources') });
  const act = useAct('personal-data');
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [worked, setWorked] = useState('');

  if (query.isLoading) return <Skeleton h={300} />;
  if (!query.data) return <Alert color="red">{query.error?.message ?? 'Could not load the sources.'}</Alert>;
  const data = query.data;
  const today = toLocal(new Date().toISOString(), data.timezone).slice(0, 10);
  const date = picked || today;

  const workOut = async () => {
    setBusy(true);
    setWorked('');
    try {
      const c = await api<{ visits: number; trips: number; removed: number }>('/locations/work-out', { method: 'POST', body: JSON.stringify({ date }) });
      setWorked(`${date}: ${count(c.visits, 'visit')} and ${count(c.trips, 'trip')} written, ${num(c.removed)} removed.`);
      query.refetch();
    } catch (x) {
      toast(`Could not work the day out. ${(x as Error).message}`, 'red');
    }
    setBusy(false);
  };
  const forget = (range: Forget, c: Counts) => {
    setForgetting(false);
    setDoomed(forgetDoomed(range, c, () => setWorked('')));
  };

  return (
    <Stack>
      <Text size="sm">Sources are under <Anchor component={Link} to="/connections" size="sm">Connections</Anchor>.</Text>
      <SectionCard h="auto" title="What is kept">
        <Stack gap={4}>
          <Text size="sm">{count(data.points, 'point')}, {count(data.visits, 'visit')} and {count(data.trips, 'trip')}{data.first_date ? `, since ${data.first_date}` : ''}.</Text>
          <Text size="sm" c="dimmed">Everything is kept until you forget it. Older backups keep it until they rotate out.</Text>
        </Stack>
      </SectionCard>
      <SectionCard h="auto" title="Who can see it">
        <Stack gap={4}>
          <Text size="sm">Exact points, routes and the map: only you.</Text>
          <Text size="sm">Visits by place name: agents with lifelog access (later, when visits go to the lifelog).</Text>
        </Stack>
      </SectionCard>
      <LifelogSwitch />
      <SectionCard h="auto" title="Work out a day again" description="Makes the visits and trips of one day again from its points. What you changed by hand stays.">
        <Stack gap="xs">
          <Group align="flex-end">
            <TextInput type="date" label="Day" max={today} value={date} onChange={(e) => { setPicked(e.currentTarget.value); setWorked(''); }} />
            <Button loading={busy} disabled={!date} onClick={workOut}>Work out again</Button>
          </Group>
          {worked && <Text size="sm" role="status">{worked}</Text>}
        </Stack>
      </SectionCard>
      <SectionCard h="auto" title="Forget a time range" description="Removes what was recorded between two times, everywhere in the hub. It cannot be undone.">
        <Actions><Button color="red" variant="light" onClick={() => setForgetting(true)}>Forget a time range</Button></Actions>
      </SectionCard>
      {forgetting && <ForgetModal date={date} tz={data.timezone} sources={lifelog.data?.sources ?? []} onClose={() => setForgetting(false)} onPick={forget} />}
      <DeleteModal doomed={doomed} queryKey="personal-data" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
