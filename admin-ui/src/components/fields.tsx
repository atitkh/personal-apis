import { Autocomplete, Button, Group, PasswordInput, Select, SimpleGrid, Stack, Textarea, TextInput } from '@mantine/core';
import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from './dirty';
import { EntityKind, EntityPicker, SuggestInput } from './pickers';

export interface Field { name: string; label: string; type?: 'date' | 'datetime-local' | 'password' | 'textarea' | 'select' | 'airport' | 'entity' | 'place' | 'zone'; kinds?: EntityKind[]; options?: [string, string][]; help?: string; required?: boolean; wide?: boolean }
const ZONES: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
interface Airport { iata: string; name: string; city?: string | null; country?: string | null }

// Airport code box: after a short pause it asks the airport search and offers code, name and city.
export function AirportInput({ value, onChange, ...rest }: { value: string; onChange: (v: string) => void; label?: string; description?: string; required?: boolean; 'aria-label'?: string; placeholder?: string; w?: number | string }) {
  const [found, setFound] = useState<Airport[]>([]);
  useEffect(() => {
    const q = value.trim();
    if (!q) { setFound([]); return; }
    let live = true;
    const t = setTimeout(() => { api<{ airports: Airport[] }>(`/flights/airports?q=${encodeURIComponent(q)}`).then((r) => { if (live) setFound(r.airports); }).catch(() => { if (live) setFound([]); }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [value]);
  const by = new Map(found.map((a) => [a.iata, a]));
  return (
    <Autocomplete {...rest} value={value} onChange={(v) => onChange(v.toUpperCase())} autoComplete="off" filter={({ options }) => options}
      data={found.map((a) => ({ value: a.iata, label: a.iata }))}
      renderOption={({ option }) => { const a = by.get(option.value); return <div><b>{option.value}</b> {a?.name}<div style={{ fontSize: 12, opacity: 0.7 }}>{[a?.city, a?.country].filter(Boolean).join(', ')}</div></div>; }} />
  );
}

// Time zone box that offers the zones of the destination typed in the same form. Picking one is up to the person.
function ZoneInput({ value, onChange, destination, ...rest }: { value: string; onChange: (v: string) => void; destination: string; label?: string; description?: string; required?: boolean }) {
  const [found, setFound] = useState<{ timezone: string; country: string }[]>([]);
  useEffect(() => {
    if (!destination.trim()) { setFound([]); return; }
    let live = true;
    const t = setTimeout(() => { api<{ zones: { timezone: string; country: string }[] }>(`/trips/zones?destination=${encodeURIComponent(destination.trim())}`).then((r) => { if (live) setFound(r.zones); }).catch(() => { if (live) setFound([]); }); }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [destination]);
  const offer = found.filter((z) => z.timezone !== value);
  return (
    <div>
      <Autocomplete {...rest} value={value} onChange={onChange} data={ZONES} limit={50} autoComplete="off" placeholder="America/New_York" />
      {!value && offer.length > 0 && (
        <Group gap={6} mt={6}>
          {offer.map((z) => <Button key={`${z.timezone}${z.country}`} size="compact-xs" variant="light" onClick={() => onChange(z.timezone)}>{z.timezone}{offer.length > 1 ? ` (${z.country})` : ''}</Button>)}
        </Group>
      )}
    </div>
  );
}

export type Values = Record<string, string>;

export const valuesOf = (fields: Field[], source: object): Values => Object.fromEntries(fields.map((f) => {
  const v = String((source as Record<string, unknown>)[f.name] ?? '');
  return [f.name, f.type === 'datetime-local' ? v.slice(0, 16) : v];
}));

// Only changed fields are handed on, so an edit never overwrites (or locks) what was left alone.
export function RecordForm({ fields, initial, submit, onSave }: { fields: Field[]; initial: Values; submit: string; onSave: (changed: Record<string, string | null>) => Promise<unknown> }) {
  const [values, setValues] = useState<Values>(initial);
  const [busy, setBusy] = useState(false);
  // Entity fields to send even when the text did not change, because their entity was just made.
  const [relink, setRelink] = useState<string[]>([]);
  useDirtyGuard(relink.length > 0 || fields.some((f) => (values[f.name] ?? '').trim() !== (initial[f.name] ?? '').trim()));
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const changed = Object.fromEntries(fields.map((f) => [f.name, (values[f.name] ?? '').trim()] as const)
      .filter(([k, v]) => relink.includes(k) || v !== (initial[k] ?? '').trim()).map(([k, v]) => [k, v || null]));
    setBusy(true);
    await onSave(changed);
    setBusy(false);
  };
  return (
    <form onSubmit={send}>
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          {fields.map((f) => {
            const common = { label: f.label, description: f.help, required: f.required, value: values[f.name] ?? '' };
            const change = (v: string) => setValues((old) => ({ ...old, [f.name]: v }));
            const input = f.type === 'entity'
              ? <EntityPicker kinds={f.kinds ?? ['person']} label={f.label} description={f.help} value={common.value} onChange={change} onCreated={() => setRelink((old) => [...old, f.name])} />
              : f.type === 'place' ? <SuggestInput field="places" {...common} onChange={change} />
              : f.type === 'zone' ? <ZoneInput {...common} onChange={change} destination={values.destination ?? ''} />
              : f.type === 'airport'
              ? <AirportInput {...common} onChange={change} />
              : f.type === 'select'
              ? <Select {...common} allowDeselect={false} data={(f.options ?? []).map(([value, label]) => ({ value, label }))} onChange={(v) => change(v ?? '')} />
              : f.type === 'textarea' ? <Textarea {...common} autosize minRows={3} onChange={(e) => change(e.currentTarget.value)} />
              : f.type === 'password' ? <PasswordInput {...common} autoComplete="off" onChange={(e) => change(e.currentTarget.value)} />
              : <TextInput {...common} type={f.type} onChange={(e) => change(e.currentTarget.value)} />;
            return <div key={f.name} style={f.wide || f.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>{input}</div>;
          })}
        </SimpleGrid>
        <Group justify="flex-end"><Button type="submit" loading={busy}>{submit}</Button></Group>
      </Stack>
    </form>
  );
}
