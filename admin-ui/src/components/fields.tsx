import { Button, Group, PasswordInput, Select, SimpleGrid, Stack, Textarea, TextInput } from '@mantine/core';
import { FormEvent, useState } from 'react';
import { useDirtyGuard } from './dirty';

export interface Field { name: string; label: string; type?: 'date' | 'datetime-local' | 'password' | 'textarea' | 'select'; options?: [string, string][]; help?: string; required?: boolean; wide?: boolean }
export type Values = Record<string, string>;

export const valuesOf = (fields: Field[], source: object): Values => Object.fromEntries(fields.map((f) => {
  const v = String((source as Record<string, unknown>)[f.name] ?? '');
  return [f.name, f.type === 'datetime-local' ? v.slice(0, 16) : v];
}));

// Only changed fields are handed on, so an edit never overwrites (or locks) what was left alone.
export function RecordForm({ fields, initial, submit, onSave }: { fields: Field[]; initial: Values; submit: string; onSave: (changed: Record<string, string | null>) => Promise<unknown> }) {
  const [values, setValues] = useState<Values>(initial);
  const [busy, setBusy] = useState(false);
  useDirtyGuard(fields.some((f) => (values[f.name] ?? '').trim() !== (initial[f.name] ?? '').trim()));
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const changed = Object.fromEntries(fields.map((f) => [f.name, (values[f.name] ?? '').trim()] as const)
      .filter(([k, v]) => v !== (initial[k] ?? '').trim()).map(([k, v]) => [k, v || null]));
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
            const input = f.type === 'select'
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
