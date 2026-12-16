import { Button, Group, Select, SimpleGrid, Stack, Switch, Text, Textarea, TextInput } from '@mantine/core';
import { FormEvent, useState } from 'react';
import { useDirtyGuard } from '../components/dirty';

export interface Field { k: string; label: string; type?: 'date' | 'number' | 'textarea' | 'select' | 'switch'; options?: string[]; help?: string; wide?: boolean }
export type Values = Record<string, string | boolean>;

export const LOG_FIELDS: Record<'fuel' | 'service' | 'odometer', (categories: string[]) => Field[]> = {
  fuel: () => [
    { k: 'miles', label: 'Odometer (miles)', type: 'number' }, { k: 'gallons', label: 'Gallons', type: 'number' },
    { k: 'total', label: 'Total paid', type: 'number' }, { k: 'unit_price', label: 'Price per gallon', type: 'number', help: 'Either one fills in the other.' },
    { k: 'date', label: 'Date', type: 'date' }, { k: 'station', label: 'Station' },
    { k: 'full_tank', label: 'Filled the tank', type: 'switch' }, { k: 'missed_previous', label: 'I missed logging a fill-up before this', type: 'switch' },
    { k: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ],
  service: (categories) => [
    { k: 'category', label: 'Work done', type: 'select', options: categories }, { k: 'date', label: 'Date', type: 'date' },
    { k: 'miles', label: 'Odometer (miles)', type: 'number' }, { k: 'cost', label: 'Cost', type: 'number' },
    { k: 'shop', label: 'Shop' }, { k: 'parts', label: 'Parts used' },
    { k: 'next_due_miles', label: 'Due again at (miles)', type: 'number' }, { k: 'next_due_date', label: 'Due again on', type: 'date' },
    { k: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ],
  odometer: () => [{ k: 'miles', label: 'Odometer (miles)', type: 'number' }, { k: 'date', label: 'Date', type: 'date' }, { k: 'notes', label: 'Notes', type: 'textarea', wide: true }],
};

const words = (s: string) => s.replace(/_/g, ' ');

// A small form over a field list. Creating sends what was filled in; editing sends only what changed ('' clears it).
export function VForm({ fields, initial, create, submitLabel, onSave }: { fields: Field[]; initial: Values; create: boolean; submitLabel: string; onSave: (body: Record<string, unknown>) => Promise<unknown> }) {
  const [v, setV] = useState<Values>(initial);
  useDirtyGuard(JSON.stringify(v) !== JSON.stringify(initial));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const put = (k: string, value: string | boolean) => setV((old) => ({ ...old, [k]: value }));
  const text = (k: string) => String(v[k] ?? '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const body = Object.fromEntries(fields.filter((f) => (create ? v[f.k] !== undefined && v[f.k] !== '' : v[f.k] !== initial[f.k]))
      .map((f) => [f.k, f.type === 'switch' ? !!v[f.k] : text(f.k) === '' ? null : text(f.k)]));
    setBusy(true);
    try { await onSave(body); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          {fields.filter((f) => !f.wide && f.type !== 'switch').map((f) => (f.type === 'select'
            ? <Select key={f.k} label={f.label} allowDeselect={false} data={(f.options ?? []).map((o) => ({ value: o, label: words(o) }))} value={text(f.k) || null} onChange={(x) => put(f.k, x ?? '')} />
            : <TextInput key={f.k} label={f.label} description={f.help} type={f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} value={text(f.k)} onChange={(e) => put(f.k, e.currentTarget.value)} />))}
        </SimpleGrid>
        {fields.filter((f) => f.type === 'switch').map((f) => <Switch key={f.k} label={f.label} checked={!!v[f.k]} onChange={(e) => put(f.k, e.currentTarget.checked)} />)}
        {fields.filter((f) => f.wide).map((f) => <Textarea key={f.k} label={f.label} autosize minRows={2} value={text(f.k)} onChange={(e) => put(f.k, e.currentTarget.value)} />)}
        {error && <Text size="sm" c="red" role="alert">{error}</Text>}
        <Group justify="flex-end"><Button type="submit" loading={busy}>{submitLabel}</Button></Group>
      </Stack>
    </form>
  );
}
