import { Alert, Badge, Button, Card, Group, Select, SimpleGrid, Skeleton, Stack, Switch, Text, Textarea, TextInput, ThemeIcon } from '@mantine/core';
import { DetailModal } from '../components/DetailModal';
import { IconAdjustments, IconBriefcase, IconCategory, IconDevices, IconDots, IconHeartbeat, IconHome, IconMessageCircle, IconPlane, IconPlus, IconSearch, IconToolsKitchen2, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api, ApiError } from '../api';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, toast, useAct, HistoryCompare } from '../components/records';
import { guard, useDirtyGuard } from '../components/dirty';
import { EmptyState, PageHeader, StatCard } from '../components/ui';

interface Pref { id: number; area: string; key: string; value: string; notes?: string | null; rev?: number; removed?: boolean; history?: Revision[] }
type Values = { area: string; key: string; value: string; notes: string };

const AREAS: [string, string][] = [['travel', 'Travel'], ['communication', 'Communication'], ['work', 'Work'], ['food', 'Food'], ['health', 'Health'],
  ['devices', 'Devices'], ['home', 'Home'], ['other', 'Other']];
const AREA = Object.fromEntries(AREAS);
const AREA_LOOK: Record<string, [typeof IconDots, string]> = {
  travel: [IconPlane, 'blue'], communication: [IconMessageCircle, 'teal'], work: [IconBriefcase, 'indigo'], food: [IconToolsKitchen2, 'orange'],
  health: [IconHeartbeat, 'red'], devices: [IconDevices, 'grape'], home: [IconHome, 'lime'], other: [IconDots, 'gray'],
};
const EXAMPLES: (Values & { label: string })[] = [
  { label: 'Seat preference: aisle', area: 'travel', key: 'seat preference', value: 'aisle', notes: '' },
  { label: 'No calls before 10 am', area: 'communication', key: 'call hours', value: 'No calls before 10 am', notes: '' },
  { label: 'Preferred airline: American', area: 'travel', key: 'preferred airline', value: 'American', notes: '' },
];
const BLANK: Values = { area: 'travel', key: '', value: '', notes: '' };
const words = (key: string) => key.replace(/_/g, ' ');
const slug = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
const clean = (v: Values) => ({ area: v.area, key: slug(v.key), value: v.value.trim(), notes: v.notes.trim() || null });

function PrefForm({ initial, create, onSave }: { initial: Values; create: boolean; onSave: (body: Record<string, unknown>) => Promise<unknown> }) {
  const [v, setV] = useState(initial);
  useDirtyGuard(JSON.stringify(v) !== JSON.stringify(initial));
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const put = (k: keyof Values) => (value: string) => setV((old) => ({ ...old, [k]: value }));
  const err = (name: string) => (error?.field === name ? error.message : undefined);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const now = clean(v);
    if (!now.key) return setError({ field: 'key', message: 'Give it a name, like airline seat.' });
    if (!now.value) return setError({ field: 'value', message: 'Give it a value, like aisle.' });
    const base = clean(initial);
    const body = Object.fromEntries(Object.entries(now).filter(([k, x]) => (create ? x != null : x !== base[k as keyof Values])));
    if (!Object.keys(body).length) return toast('Nothing changed', 'blue');
    setBusy(true);
    try {
      await onSave(body);
    } catch (x) {
      setError({ field: x instanceof ApiError ? x.data.field : undefined, message: (x as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="sm">
        <Select label="Area" data={AREAS.map(([value, label]) => ({ value, label }))} value={v.area} allowDeselect={false} onChange={(x) => put('area')(x ?? 'other')} error={err('area')} />
        <TextInput label="Name" description="A short name, like airline seat." maxLength={60} value={v.key} onChange={(e) => put('key')(e.currentTarget.value)} error={err('key')} />
        <TextInput label="Value" description="Plain facts only: no passwords, numbers or keys." maxLength={500} value={v.value} onChange={(e) => put('value')(e.currentTarget.value)} error={err('value')} />
        <Textarea label="Notes (optional)" maxLength={300} autosize minRows={2} value={v.notes} onChange={(e) => put('notes')(e.currentTarget.value)} error={err('notes')} />
        {error && !['area', 'key', 'value', 'notes'].includes(error.field ?? '') && <Text size="sm" c="red" role="alert">{error.message}</Text>}
        <Group justify="flex-end"><Button type="submit" loading={busy}>{create ? 'Add preference' : 'Save changes'}</Button></Group>
      </Stack>
    </form>
  );
}

export function Preferences() {
  const [params, setParams] = useSearchParams();
  const removedMode = params.get('removed') === '1';
  const area = AREA[params.get('area') ?? ''] ? params.get('area')! : '';
  const q = (params.get('q') ?? '').slice(0, 80);
  const openId = /^\d+$/.test(params.get('id') ?? '') ? params.get('id')! : '';
  const adding = params.get('new') === '1';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [prefill, setPrefill] = useState<Values>(BLANK);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('preferences');

  const live = useQuery({ queryKey: ['preferences', 'live'], queryFn: () => api<{ preferences: Pref[] }>('/preferences?limit=200') });
  const gone = useQuery({ queryKey: ['preferences', 'removed'], queryFn: () => api<{ preferences: Pref[]; total: number }>('/preferences?removed=true&limit=200') });
  const item = useQuery({ queryKey: ['preferences', 'item', openId], queryFn: () => api<Pref>(`/preferences/${openId}`), enabled: !!openId });

  const all = (removedMode ? gone.data : live.data)?.preferences ?? [];
  const needle = q.trim().toLowerCase();
  const shown = all.filter((p) => (!area || p.area === area)
    && (!needle || [words(p.key), p.value, p.notes, AREA[p.area], p.area].some((t) => t && String(t).toLowerCase().includes(needle))));
  const areas = AREAS.filter(([k]) => shown.some((p) => p.area === k));

  const add = (values: Values = BLANK) => { setPrefill(values); set({ new: '1', id: '' }); };
  const post = (path: string, body: object = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });
  const bringBack = (p: Pref) => act(() => post(`/preferences/${p.id}/restore`), `${words(p.key)} restored`);
  const remove = (p: Pref) => setAsk({
    title: `Remove ${words(p.key)}?`, body: 'It leaves the list and what agents read. Its history is kept, and you can bring it back from Removed.',
    confirm: 'Remove', danger: true, run: () => act(() => post(`/preferences/${p.id}/unset`), `${words(p.key)} removed`),
  });
  const destroy = async (p: Pref) => {
    try {
      const pre = await api<{ key: string; area: string; removed?: boolean; counts: { revisions: number } }>(`/preferences/${p.id}/delete-preview`);
      setDoomed({
        path: `/preferences/${p.id}`, title: `Delete ${words(pre.key)}?`, after: () => set({ id: '' }),
        goes: [`The preference ${words(pre.key)} in ${AREA[pre.area] ?? pre.area}${pre.removed ? ' (it is already removed)' : ''}`, `${pre.counts.revisions} revision(s)`, 'What agents read for it, if it was live'],
      });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };
  const d = openId && String(item.data?.id) === openId ? item.data : undefined;

  return (
    <Stack gap="md">
      <PageHeader title="Preferences" description="Plain facts about how you like things, so you do not repeat them."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => add()}>Add preference</Button>} />
      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
        <StatCard label="Preferences" value={live.data?.preferences.length ?? '-'} icon={IconAdjustments} onClick={() => set({ removed: '' })} active={!removedMode} />
        <StatCard label="Areas in use" value={live.data ? new Set(live.data.preferences.map((p) => p.area)).size : '-'} icon={IconCategory} color="teal" />
        <StatCard label="Removed" value={gone.data?.total ?? '-'} icon={IconTrash} color="gray" onClick={() => set({ removed: removedMode ? '' : '1' })} active={removedMode} />
      </SimpleGrid>
      <Card padding="sm">
        <Group gap="sm">
          <TextInput placeholder="Search preferences" aria-label="Search preferences" leftSection={<IconSearch size={16} />} value={q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
          <Select aria-label="Area" placeholder="All areas" clearable data={AREAS.map(([value, label]) => ({ value, label }))} value={area || null} onChange={(x) => set({ area: x ?? '' })} />
          <Switch label="Removed" checked={removedMode} onChange={(e) => set({ removed: e.currentTarget.checked ? '1' : '' })} />
        </Group>
      </Card>
      {(live.error || gone.error) && <Alert color="red">{((live.error || gone.error) as Error).message}</Alert>}
      {live.isPending || gone.isPending ? <Skeleton h={200} /> : !shown.length ? (
        <Card>
          <EmptyState icon={IconAdjustments}>{all.length ? 'No preference matches.' : removedMode ? 'Nothing removed.' : 'No preferences yet. Start from an example or add your own.'}</EmptyState>
          {!all.length && !removedMode && <Group justify="center">{EXAMPLES.map((x) => <Button key={x.key} size="xs" variant="light" onClick={() => add(x)}>{x.label}</Button>)}</Group>}
        </Card>
      ) : (
        <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="md">
          {areas.map(([k, label]) => {
            const [Icon, color] = AREA_LOOK[k] ?? AREA_LOOK.other;
            const rows = shown.filter((p) => p.area === k);
            return (
              <Card key={k} padding="md" radius="md" className="project-card" style={{ '--accent': `var(--mantine-color-${color}-6)` }}>
                <Group justify="space-between" mb="sm" wrap="nowrap">
                  <Group gap="sm" wrap="nowrap">
                    <ThemeIcon variant="light" color={color} size="lg" radius="md"><Icon size={18} /></ThemeIcon>
                    <div><Text fw={600} lh={1.2}>{label}</Text><Text size="xs" c="dimmed">{rows.length} {rows.length === 1 ? 'preference' : 'preferences'}</Text></div>
                  </Group>
                  {!removedMode && <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => add({ ...BLANK, area: k })}>Add</Button>}
                </Group>
                <Stack gap={0}>
                  {rows.map((p, i) => (
                    <Group key={p.id} justify="space-between" wrap="nowrap" align="flex-start" py={8} onClick={() => set({ id: String(p.id), new: '' })}
                      style={{ cursor: 'pointer', borderTop: i ? '1px solid var(--mantine-color-default-border)' : undefined }}>
                      <div style={{ minWidth: 0 }}>
                        <Text size="xs" c="dimmed" tt="capitalize">{words(p.key)}</Text>
                        <Text size="sm" fw={500}>{p.value}</Text>
                        {p.notes && <Text size="xs" c="dimmed" lineClamp={2}>{p.notes}</Text>}
                      </div>
                      <Group gap={4} wrap="nowrap" onClick={(e) => e.stopPropagation()}>
                        {removedMode && <Button size="compact-xs" variant="light" onClick={() => bringBack(p)}>Restore</Button>}
                        <Button size="compact-xs" variant="subtle" onClick={() => set({ id: String(p.id), new: '' })}>{removedMode ? 'Open' : 'Edit'}</Button>
                        {removedMode && <Button size="compact-xs" variant="subtle" color="red" onClick={() => destroy(p)}>Delete</Button>}
                      </Group>
                    </Group>
                  ))}
                </Stack>
              </Card>
            );
          })}
        </SimpleGrid>
      )}

      {adding && (
        <DetailModal title={"Add preference"} onClose={() => set({ new: '' })} size="min(560px, 94vw)">
        {adding && <PrefForm initial={prefill} create onSave={async (body) => {
          await post('/preferences', body);
          toast('Preference saved');
          setPrefill(BLANK);
          set({ new: '' });
          await act(async () => {});
        }} />}
        </DetailModal>
      )}

      {!!openId && (
        <DetailModal title={d ? words(d.key) : 'Preference'} onClose={() => set({ id: '' })} size="min(560px, 94vw)">
        {item.error ? <Alert color="red">{(item.error as Error).message}</Alert> : !d ? <Skeleton h={200} /> : (
          <Stack gap="lg">
            {d.removed ? (
              <Stack gap="xs">
                <Badge color="gray">Removed</Badge>
                <Text size="sm">{d.value}</Text>
                <Group><Button variant="light" onClick={() => bringBack(d)}>Restore</Button></Group>
              </Stack>
            ) : (
              <PrefForm key={`${d.id}-${d.rev}`} create={false} initial={{ area: d.area, key: words(d.key), value: d.value, notes: d.notes ?? '' }}
                onSave={async (body) => {
                  await api(`/preferences/${d.id}`, { method: 'PATCH', body: JSON.stringify(body) });
                  await act(async () => {}, 'Changes saved');
                }} />
            )}
            <Linked domain="preferences" id={d.id} />
            <HistoryCompare path={`/preferences/${d.id}`} current={d} history={d.history ?? []} onRestore={(rev) => setAsk({
              title: `Restore revision ${rev}?`, body: `The name, value and notes of revision ${rev} become current, as a new revision. What you see now stays in the history.`,
              confirm: 'Restore', run: () => act(() => post(`/preferences/${d.id}/restore`, { rev }), `Revision ${rev} restored`),
            })} />
            <Group>
              {!d.removed && <Button variant="light" color="orange" onClick={() => remove(d)}>Remove</Button>}
              <Button variant="subtle" color="red" onClick={() => destroy(d)}>Delete permanently</Button>
            </Group>
          </Stack>
        )}
        </DetailModal>
      )}
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="preferences" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
