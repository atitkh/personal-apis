import { Alert, Badge, Button, Group, Select, Skeleton, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { when } from '../components/records';
import { Actions, SectionCard } from '../components/ui';
import { PublicationsState, SOURCE_NAMES, syncWords, usePublicationCall, usePublications } from './Publications';
import { Section, useSave } from './Settings';
import { ago } from './SettingsBackups';

function Form({ s }: { s: PublicationsState }) {
  const [draft, setDraft] = useState<{ orcid?: string; auto?: boolean; every?: string }>({});
  const { save, saving, error } = useSave('Publication settings saved');
  const v = { orcid: s.orcid, auto: s.auto, every: s.every, ...draft };
  const submit = async () => { if (await save({ publications: { orcid: v.orcid.trim() || null, auto: v.auto, every: v.every } })) setDraft({}); };
  return (
    <Section title="Publications" onSubmit={submit} note="The hub reads the public works of this ORCID iD and fills the publication details and citation counts of your papers. What you typed yourself is never changed.">
      <TextInput label="ORCID iD" value={v.orcid} onChange={(e) => { const orcid = e.currentTarget.value; setDraft((d) => ({ ...d, orcid })); }} error={error?.field === 'publications.orcid' ? error.message : undefined}
        description="Leave empty for the default." />
      <Switch label="Sync automatically" checked={v.auto} onChange={(e) => { const auto = e.currentTarget.checked; setDraft((d) => ({ ...d, auto })); }} />
      <Select label="How often" allowDeselect={false} disabled={!v.auto} value={v.every} onChange={(every) => setDraft((d) => ({ ...d, every: every ?? 'daily' }))}
        data={[{ value: 'daily', label: 'Every day' }, { value: 'weekly', label: 'Every week' }]} />
      {error && error.field !== 'publications.orcid' && <Alert color="red">{error.message}</Alert>}
      <Actions><Button type="submit" loading={saving}>Save publication settings</Button></Actions>
    </Section>
  );
}

export function SettingsPublications() {
  const state = usePublications();
  const { busy, call } = usePublicationCall();
  if (state.isLoading) return <Skeleton h={300} />;
  const s = state.data;
  if (!s) return <Alert color="red">{state.error?.message ?? 'Could not load the publication settings.'}</Alert>;
  return (
    <Stack>
      <Form s={s} />
      <SectionCard h="auto" title="Last sync" description="A source that does not answer changes nothing; it is asked again at the next sync.">
        <Stack gap="xs">
          <Text size="sm">{s.last_run.last_try_at ? `Ran ${ago(s.last_run.last_try_at)} (${when(s.last_run.last_try_at)}).` : 'Never ran.'}{s.next_run_at ? ` Next: ${when(s.next_run_at)}.` : ''}</Text>
          {s.sources.map((x) => (
            <Group key={x.source} gap="xs">
              <Text size="sm" w={140}>{SOURCE_NAMES[x.source] ?? x.source}</Text>
              <Badge variant="light" tt="none" color={x.last_error ? 'orange' : x.last_ok_at ? 'green' : 'gray'}>{x.last_error ?? (x.last_ok_at ? 'Answered' : 'Not needed yet')}</Badge>
              {(x.last_error ? x.last_ok_at : null) && <Text size="xs" c="dimmed">last answered {ago(x.last_ok_at!)}</Text>}
            </Group>
          ))}
          <Actions><Button variant="default" loading={!!busy} onClick={() => call('/publications/sync', {}, syncWords)}>Sync now</Button></Actions>
        </Stack>
      </SectionCard>
    </Stack>
  );
}
