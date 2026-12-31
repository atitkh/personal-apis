import { Alert, Anchor, Button, Group, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Counts, Forget, ForgetModal, forgetDoomed, toLocal } from '../components/forgetRange';
import { Ask, ConfirmModal, DeleteModal, Doomed, toast, useAct } from '../components/records';
import { Actions, SectionCard } from '../components/ui';
import type { SourcesData } from './connectionsShared';
import { NowCard } from './NowCard';
import { Section, SettingsData, useSave } from './Settings';

interface LifelogMode { mode: 'off' | 'write' }

const num = (n: number) => n.toLocaleString();
const count = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

const VISITS = { path: '/locations/lifelog', label: 'Write visits and trips to the lifelog', text: 'Finished visits and trips become lifelog entries.', off: 'New visits and trips are then missing in the lifelog and the digest.' };
const WORK = { path: '/locations/lifelog/work', label: 'Write work with agents to the lifelog', text: 'Work you were part of becomes a lifelog entry once it is over. What agents do alone does not.', off: 'New work with agents is then missing in the lifelog and the digest.' };
const CALENDAR = { path: '/connections/lifelog', label: 'Write calendar meetings to the lifelog', text: 'Meetings of the connected calendars become lifelog entries once they are over.', off: 'New meetings are then missing in the lifelog and the digest.' };

function LifelogSwitch({ what }: { what: typeof VISITS }) {
  const query = useQuery({ queryKey: ['personal-data', 'lifelog-mode', what.path], queryFn: () => api<LifelogMode>(what.path) });
  const act = useAct('personal-data');
  const [ask, setAsk] = useState<Ask | null>(null);
  const data = query.data;
  const set = (mode: LifelogMode['mode']) => act(() => api(what.path, { method: 'PUT', body: JSON.stringify({ mode }) }), mode === 'write' ? 'Writing is on' : 'Writing is off');
  if (!data) return query.error ? <Alert color="red">{query.error.message}</Alert> : <Skeleton h={50} />;
  return (
    <>
      <Switch
        label={what.label}
        description={`${what.text} Now ${data.mode === 'write' ? 'on' : 'off'}.`}
        checked={data.mode === 'write'}
        onChange={(e) => (e.currentTarget.checked
          ? set('write')
          : setAsk({ title: 'Stop writing to the lifelog?', body: what.off, confirm: 'Switch off', danger: true, run: () => set('off') }))}
      />
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function QuietHours({ data }: { data: SettingsData }) {
  const [draft, setDraft] = useState<string | null>(null);
  const hours = draft ?? String(data.settings.locations.quiet_hours);
  const { save, saving, error, setError } = useSave('Settings saved');
  const submit = async () => {
    if (hours.trim() === '') return setError({ message: 'Fill in the number of hours (0 switches it off).', field: 'locations.quiet_hours' });
    if (await save({ locations: { quiet_hours: Number(hours) } })) setDraft(null);
  };
  return (
    <Section title="When location points stop" onSubmit={submit} note="You are also warned when Home Assistant shows you moved and Overland sent nothing.">
      <TextInput type="number" min={0} max={720} label="Warn after (hours)" value={hours} error={error?.message} onChange={(e) => setDraft(e.currentTarget.value)}
        description="When no source sent a point for this long. 0 switches this warning off. Default 24." />
      <Actions><Button type="submit" loading={saving}>Save</Button></Actions>
    </Section>
  );
}

function KeepAndSearch({ data }: { data: SettingsData }) {
  const s = data.settings;
  const [draft, setDraft] = useState<{ days?: string; url?: string }>({});
  const days = draft.days ?? String(s.signals.keep_days);
  const url = draft.url ?? s.places.search_url;
  const { save, saving, error, setError } = useSave('Settings saved');
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const submit = async () => {
    if (days.trim() === '') return setError({ message: 'Fill in the number of days (0 keeps them for good).', field: 'signals.keep_days' });
    if (await save({ signals: { keep_days: Number(days) }, places: { search_url: url.trim() } })) setDraft({});
  };
  return (
    <Section title="Work signals and place search" onSubmit={submit} note="Work signals say what kind of work an agent did, when and in which project, and when you wrote to it. Never what was written.">
      <TextInput type="number" min={0} max={36500} label="Keep work signals (days)" value={days} error={err('signals.keep_days')}
        onChange={(e) => { const v = e.currentTarget.value; setDraft((x) => ({ ...x, days: v })); }}
        description="Older ones are removed once a day. 0 keeps them for good. Default 0." />
      <TextInput label="Place search address" placeholder={data.defaults.places.search_url} value={url} error={err('places.search_url')}
        onChange={(e) => { const v = e.currentTarget.value; setDraft((x) => ({ ...x, url: v })); }}
        description={`Asked only when you press Search on the Places page. Default ${data.defaults.places.search_url}. Leave empty to switch the search off.`} />
      {error && !['signals.keep_days', 'places.search_url'].includes(error.field ?? '') && <Alert color="red">{error.message}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save</Button></Actions>
    </Section>
  );
}

export function SettingsPersonalData() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<SettingsData>('/settings') });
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
      <NowCard />
      <LifelogSwitch what={VISITS} />
      <LifelogSwitch what={WORK} />
      <LifelogSwitch what={CALENDAR} />
      {settings.data && <QuietHours data={settings.data} />}
      {settings.data ? <KeepAndSearch data={settings.data} /> : settings.error && <Alert color="red">{settings.error.message}</Alert>}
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
