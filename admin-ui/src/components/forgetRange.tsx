import { Button, Group, Modal, NativeSelect, Stack, Text, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Doomed, when } from './records';

// "Forget a time range", used by the lifelog page and the personal data settings.
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
// Times are shown and typed in the hub's time zone, not the browser's.
export const toLocal = (iso: string, tz: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16).replace(' ', 'T');
export const fromLocal = (v: string, tz: string) => {
  const guess = Date.parse(`${v}Z`);
  return new Date(guess - (Date.parse(`${toLocal(new Date(guess).toISOString(), tz)}Z`) - guess)).toISOString();
};
export interface Forget { from: string; to: string; source?: string }
export interface Counts { observations: number; episodes: number; links: number; location_points: number; location_visits: number; location_trips: number; health_hours: number; health_days: number; work_signals: number; work_presence: number }
const whereabouts = (c: Counts) => c.location_points + c.location_visits + c.location_trips + c.health_hours + c.health_days + c.work_signals + c.work_presence;
const whereaboutsText = (c: Counts) => `${plural(c.location_points, 'location point')}, ${plural(c.location_visits, 'visit')}, ${plural(c.location_trips, 'trip')}, ${plural(c.health_hours + c.health_days, 'health value')} and ${plural(c.work_signals + c.work_presence, 'work signal')}`;

// Pick a range, see what it holds, then confirm in the delete dialog. Nothing is deleted here.
export function ForgetModal({ date, tz, sources, onClose, onPick }: { date: string; tz: string; sources: { label: string }[]; onClose: () => void; onPick: (range: Forget, counts: Counts) => void }) {
  const [from, setFrom] = useState(`${date}T00:00`);
  const [to, setTo] = useState(`${date}T23:59`);
  const [source, setSource] = useState('');
  let range: Forget | null = null;
  let problem = '';
  if (!from || !to) problem = 'Pick both a start and an end.';
  else {
    const lo = fromLocal(from, tz);
    const hi = new Date(Date.parse(fromLocal(to, tz)) + 59999).toISOString(); // the end minute counts in full
    if (hi < lo) problem = 'The end is before the start.';
    else range = { from: lo, to: hi, ...(source ? { source } : {}) };
  }
  const pre = useQuery({ queryKey: ['lifelog', 'forget-preview', range], enabled: !!range, gcTime: 0, queryFn: () => api<{ counts: Counts }>(`/lifelog/forget-preview?${new URLSearchParams({ ...range! })}`) });
  const c = range ? pre.data?.counts : undefined;
  const empty = !!c && !c.observations && !c.episodes && !whereabouts(c);
  return (
    <Modal opened onClose={onClose} title="Forget a time range">
      <Stack gap="sm">
        <Text size="sm">Pick the range to remove. Nothing is deleted yet: the next step shows what goes and asks you to confirm.</Text>
        <TextInput type="datetime-local" label="From" description={`Time in ${tz}.`} value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
        <TextInput type="datetime-local" label="To" description="This minute is included." value={to} onChange={(e) => setTo(e.currentTarget.value)} />
        <NativeSelect label="Only this source (optional)" value={source} onChange={(e) => setSource(e.currentTarget.value)}
          data={[{ value: '', label: 'All sources' }, ...sources.filter((x) => x.label).map((x) => ({ value: x.label, label: x.label }))]} />
        <Text size="sm" role="status" c={problem || pre.error ? 'red' : 'dimmed'}>{problem || (pre.error ? (pre.error as Error).message
          : !c ? 'Checking what it would remove.' : empty ? 'There is nothing in that range.'
          : `This range holds ${plural(c.observations, 'raw line')}, ${plural(c.episodes, 'episode')} lying fully inside it and ${plural(c.links, 'link')}.${whereabouts(c) ? ` Also ${whereaboutsText(c)}.` : ''}`)}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button color="red" disabled={!c || empty} onClick={() => onPick(range!, c!)}>Continue</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// What the confirm dialog (DeleteModal) shows and sends.
export const forgetDoomed = (range: Forget, c: Counts, after: () => void): Doomed => ({
    path: '/lifelog/observations', extra: range, title: 'Forget this time range?', backup: true,
    goes: [plural(c.observations, 'raw line'), `${plural(c.episodes, 'episode')} lying fully inside the range`, `${plural(c.links, 'link')} between lines and episodes`, 'Their entries in search',
      ...(whereabouts(c) ? [`${whereaboutsText(c)} (visits and trips that only touch the range go too)`] : [])],
    stays: ['Episodes that only overlap the range (they stay, without the links to lines that go)', 'Anything outside the range or, when a source is chosen, from other sources'],
    warn: `Range: ${when(range.from)} to ${when(range.to)}${range.source ? `, only lines from ${range.source}` : ''}.`,
    done: (out) => `Forgot ${plural(out.counts.observations, 'raw line')}, ${plural(out.counts.episodes, 'episode')} and ${plural(out.counts.links, 'link')}${whereabouts(out.counts) ? `, and ${whereaboutsText(out.counts)}` : ''}`, after,
  });
