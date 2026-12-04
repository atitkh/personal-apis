import { Alert, Badge, Button, Card, Drawer, Group, Select, SimpleGrid, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { IconMapPin, IconPlus, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Linked } from '../components/notes';
import { api } from '../api';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, DeleteModal, Doomed,  Revision, toast, useAct, HistoryCompare } from '../components/records';
import { guard } from '../components/dirty';
import { EmptyState, PageHeader } from '../components/ui';

interface Rule { id: number; type: string; value: string | null; lat: number | null; lon: number | null; radius_m: number | null; exclude: boolean | number; priority: number }
interface Place { id: number; label: string; kind: string; notes: string | null; rev: number; rules: Rule[] }
interface Suggestion { id: number; geocode?: string | null; zone?: string | null; lat?: number | null; lon?: number | null; count: number }

const KINDS = ['home', 'campus', 'family', 'friend', 'store', 'transit', 'other'];
const placeFields: Field[] = [
  { name: 'label', label: 'Name', required: true }, { name: 'kind', label: 'Kind', type: 'select', options: KINDS.map((k) => [k, k]) },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];
const ruleFields: Field[] = [
  { name: 'type', label: 'Type', type: 'select', options: [['street', 'Street: text in the address'], ['zone', 'Zone'], ['radius', 'Radius around a point']] },
  { name: 'value', label: 'Address text, zone or caption', help: 'Optional for a radius.' },
  { name: 'lat', label: 'Latitude', help: 'Radius only' }, { name: 'lon', label: 'Longitude', help: 'Radius only' },
  { name: 'radius_m', label: 'Radius in metres', help: 'Radius only' }, { name: 'priority', label: 'Priority' },
  { name: 'exclude', label: 'Effect', type: 'select', options: [['no', 'This place'], ['yes', 'Not this place']] },
];
const ruleText = (r: Rule) => `${r.exclude ? 'Not: ' : ''}${r.type} ${r.type === 'radius' ? `${r.lat}, ${r.lon} within ${r.radius_m} m` : r.value}${r.priority ? `, priority ${r.priority}` : ''}`;
const ruleBody = (changed: Record<string, string | null>) => Object.fromEntries(Object.entries(changed).map(([k, v]) => [k,
  k === 'exclude' ? v === 'yes' : v && ['lat', 'lon', 'radius_m', 'priority'].includes(k) ? Number(v) : v]));
const seenAt = (s: Suggestion) => s.geocode || s.zone || `${s.lat}, ${s.lon}`;

export function Places() {
  const [params, setParams] = useSearchParams();
  const kind = KINDS.includes(params.get('kind') ?? '') ? params.get('kind')! : '';
  const q = (params.get('q') ?? '').slice(0, 80);
  const queue = params.get('tab') === 'queue';
  const status = ['accepted', 'dismissed'].includes(params.get('status') ?? '') ? params.get('status')! : 'pending';
  const openId = /^\d+$/.test(params.get('id') ?? '') ? params.get('id')! : '';
  const adding = params.get('new') === '1';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [ruleId, setRuleId] = useState<number | 'new' | null>(null);
  const [names, setNames] = useState<Suggestion | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const act = useAct('places');
  const list = useQuery({ queryKey: ['places', 'list'], queryFn: () => api<{ places: Place[] }>('/places') });
  const sugg = useQuery({ queryKey: ['places', 'queue', status], queryFn: () => api<{ suggestions: Suggestion[] }>(`/places/suggestions?status=${status}&limit=200`), enabled: queue });
  const item = useQuery({ queryKey: ['places', 'item', openId], queryFn: () => api<Place>(`/places/${openId}`), enabled: !!openId });
  const past = useQuery({ queryKey: ['places', 'history', openId], queryFn: () => api<{ revisions: Revision[] }>(`/places/${openId}/history`), enabled: !!openId });
  const all = list.data?.places ?? [];
  const needle = q.trim().toLowerCase();
  const shown = all.filter((p) => (!kind || p.kind === kind) && (!needle || p.label.toLowerCase().includes(needle) || (p.notes ?? '').toLowerCase().includes(needle)));
  const d = openId && String(item.data?.id) === openId ? item.data : undefined;
  const rule = d?.rules.find((r) => r.id === ruleId);
  const send = (method: string, path: string, body: object = {}) => api(path, { method, body: JSON.stringify(body) });
  const close = () => { setRuleId(null); set({ id: '' }); };
  const destroy = async (p: Place) => {
    try {
      await api(`/places/${p.id}/delete-preview`);
      setDoomed({ path: `/places/${p.id}`, title: `Delete ${p.label}?`, after: close, goes: [`The place ${p.label}`, `${p.rules.length} rule(s)`, 'Its revisions'] });
    } catch (e) {
      toast(`Could not check what a delete would take. ${(e as Error).message}`, 'red');
    }
  };

  return (
    <Stack gap="md">
      <PageHeader title="Places" description="Where you go, and the rules that recognise it."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => set({ new: '1', id: '' })}>New place</Button>} />
      <Group gap="xs">
        <Button size="xs" variant={queue ? 'default' : 'filled'} onClick={() => set({ tab: '' })}>Places</Button>
        <Button size="xs" variant={queue ? 'filled' : 'default'} onClick={() => set({ tab: 'queue' })}>Suggestions</Button>
      </Group>
      <Card padding="sm">
        <Group gap="sm">
          {queue ? <Select aria-label="Status" data={['pending', 'accepted', 'dismissed']} value={status} allowDeselect={false} onChange={(x) => set({ status: x ?? '' })} /> : (
            <>
              <TextInput placeholder="Search places" aria-label="Search places" leftSection={<IconSearch size={16} />} value={q} maxLength={80} onChange={(e) => set({ q: e.currentTarget.value })} style={{ flex: 1, minWidth: 200 }} />
              <Select aria-label="Kind" placeholder="All kinds" clearable data={KINDS} value={kind || null} onChange={(x) => set({ kind: x ?? '' })} />
            </>
          )}
        </Group>
      </Card>
      {(list.error || sugg.error) && <Alert color="red">{((list.error || sugg.error) as Error).message}</Alert>}
      {(queue ? sugg.isPending : list.isPending) ? <Skeleton h={200} /> : queue ? (
        <Stack gap="xs">
          {!sugg.data?.suggestions.length && <Card><EmptyState icon={IconMapPin}>No {status} suggestions.</EmptyState></Card>}
          {sugg.data?.suggestions.map((s) => (
            <Card key={s.id} padding="sm">
              <Group justify="space-between">
                <div><Text size="sm" fw={500}>{seenAt(s)}</Text><Text size="xs" c="dimmed">Seen {s.count} time(s)</Text></div>
                {status === 'pending' && (
                  <Group gap="xs">
                    <Button size="compact-sm" onClick={() => setNames(s)}>Name it</Button>
                    <Select aria-label="Add to a place" placeholder="Add to place" searchable data={all.map((p) => ({ value: String(p.id), label: p.label }))} value={null}
                      onChange={(x) => x && act(() => send('POST', `/places/suggestions/${s.id}/accept`, { place_id: Number(x) }), 'Added')} />
                    <Button size="compact-sm" variant="subtle" onClick={() => act(() => send('POST', `/places/suggestions/${s.id}/dismiss`), 'Dismissed')}>Dismiss</Button>
                  </Group>
                )}
              </Group>
            </Card>
          ))}
        </Stack>
      ) : !shown.length ? <Card><EmptyState icon={IconMapPin}>{all.length ? 'No place matches.' : 'No places yet.'}</EmptyState></Card> : (
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
          {shown.map((p) => (
            <Card key={p.id} padding="sm">
              <Group justify="space-between" wrap="nowrap">
                <div style={{ minWidth: 0 }}>
                  <Group gap={6}><Text size="sm" fw={500}>{p.label}</Text><Badge size="xs" variant="light">{p.kind}</Badge></Group>
                  <Text size="xs" c="dimmed">{p.rules.length} rule(s){p.notes ? `, ${p.notes}` : ''}</Text>
                </div>
                <Button size="compact-xs" variant="subtle" onClick={() => set({ id: String(p.id), new: '' })}>Open</Button>
              </Group>
            </Card>
          ))}
        </SimpleGrid>
      )}

      <Drawer opened={adding || !!names} onClose={() => guard(() => { setNames(null); set({ new: '' }); })} position="right" size="md" title={names ? `Name ${seenAt(names)}` : 'New place'} closeOnClickOutside={false}>
        {(adding || names) && <RecordForm key={names?.id ?? 'new'} fields={placeFields} initial={{ label: '', kind: 'other', notes: '' }} submit={names ? 'Name it' : 'Add place'}
          onSave={async (changed) => {
            const body = { kind: 'other', ...changed };
            if (await act(() => send('POST', names ? `/places/suggestions/${names.id}/accept` : '/places', body), 'Saved')) { setNames(null); set({ new: '' }); }
          }} />}
      </Drawer>
      <Drawer opened={!!openId} onClose={() => guard(close)} position="right" size="lg" title={d?.label ?? 'Place'} closeOnClickOutside={false}>
        {item.error && <Alert color="red">{(item.error as Error).message}</Alert>}
        {openId && !d && !item.error && <Skeleton h={200} />}
        {d && (
          <Stack gap="md">
            <RecordForm key={`${d.id}-${d.rev}`} fields={placeFields} initial={valuesOf(placeFields, d)} submit="Save changes"
              onSave={async (changed) => { if (Object.keys(changed).length) await act(() => send('PATCH', `/places/${d.id}`, changed), 'Saved'); else toast('Nothing changed', 'blue'); }} />
            <Group justify="space-between"><Text fw={600}>Rules</Text><Button size="compact-sm" variant="light" onClick={() => setRuleId('new')}>Add rule</Button></Group>
            {d.rules.map((r) => (
              <Group key={r.id} justify="space-between" wrap="nowrap">
                <Text size="sm">{ruleText(r)}</Text>
                <Group gap={4} wrap="nowrap">
                  <Button size="compact-xs" variant="subtle" onClick={() => setRuleId(r.id)}>Edit</Button>
                  <Button size="compact-xs" variant="subtle" color="red" onClick={() => setAsk({ title: 'Remove this rule?', body: ruleText(r), confirm: 'Remove', danger: true, run: () => act(() => api(`/places/${d.id}/rules/${r.id}`, { method: 'DELETE' }), 'Removed') })}>Remove</Button>
                </Group>
              </Group>
            ))}
            {(ruleId === 'new' || rule) && (
              <Card withBorder>
                <RecordForm key={String(ruleId)} fields={ruleFields} submit={rule ? 'Save rule' : 'Add rule'}
                  initial={rule ? { ...valuesOf(ruleFields, rule), exclude: rule.exclude ? 'yes' : 'no' } : { type: 'street', exclude: 'no', priority: '0' }}
                  onSave={async (changed) => {
                    const body = ruleBody(rule ? changed : { type: 'street', ...changed });
                    if (await act(() => send(rule ? 'PATCH' : 'POST', `/places/${d.id}/rules${rule ? `/${rule.id}` : ''}`, body), 'Rule saved')) setRuleId(null);
                  }} />
              </Card>
            )}
            <Group><Button variant="subtle" color="red" onClick={() => destroy(d)}>Delete place</Button></Group>
            <Linked domain="places" id={d.id} />
            <HistoryCompare path={`/places/${d.id}`} current={d} history={past.data?.revisions ?? []} onRestore={(rev) => setAsk({ title: `Restore revision ${rev}?`, body: 'It becomes a new revision.', confirm: 'Restore', run: () => act(() => send('POST', `/places/${d.id}/restore`, { rev }), 'Restored') })} />
          </Stack>
        )}
      </Drawer>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="places" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
