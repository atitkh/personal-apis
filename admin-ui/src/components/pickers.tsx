import { Autocomplete, Button, Group, MultiSelect, Select, Stack, TagsInput } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { toast } from './records';

export type EntityKind = 'person' | 'organization';
interface Entity { id: number; kind: string; name: string; aliases: string[] }

const ADD = '\u0000add:';
const fold = (s: string) => s.trim().toLowerCase();

interface PickerProps {
  kinds: EntityKind[]; label: string; description?: string; maxLength?: number; maxValues?: number;
  // Called after an entity was made here: the record field must be sent again so it links, even if the text is the same.
  onCreated?: () => void;
}
type Props = PickerProps & ({ multi: true; value: string[]; onChange: (v: string[]) => void } | { multi?: false; value: string; onChange: (v: string) => void });

// Entities of the allowed kinds, found by name or other name, stored by canonical name. Stored values that match no
// entity stay shown and removable, and can be added as an entity.
export function EntityPicker(props: Props) {
  const { kinds, label, description, maxLength = 80, maxValues, onCreated } = props;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useQuery({ queryKey: ['entities', 'list'], queryFn: () => api<{ entities: Entity[] }>('/entities?limit=200') });
  const found = (list.data?.entities ?? []).filter((e) => (kinds as string[]).includes(e.kind));
  const values = props.multi ? props.value : props.value ? [props.value] : [];
  const known = (v: string) => found.some((e) => fold(e.name) === fold(v) || e.aliases.some((a) => fold(a) === fold(v)));
  const names = [...new Set([...found.map((e) => e.name), ...values])];
  const typed = search.trim().replace(/\s+/g, ' ');
  // A single Select shows the picked label in its search box; that is not a search.
  const query = !props.multi && typed === props.value ? '' : typed;
  const offer = query && query.length <= maxLength && !found.some((e) => fold(e.name) === fold(query)) && !known(query);
  const data = [
    ...names.map((n) => ({ value: n, label: n })),
    ...(offer ? kinds.map((k) => ({ value: `${ADD}${k}`, label: `Add new ${k} “${query}”` })) : []),
  ];
  const aliases = new Map<string, string[]>();
  for (const e of found) aliases.set(e.name, [...(aliases.get(e.name) ?? []), ...e.aliases]);

  const set = (next: string[]) => { if (props.multi) props.onChange(next); else props.onChange(next[0] ?? ''); };
  // `old` is the unmatched value being turned into an entity, if any.
  const create = async (kind: EntityKind, name: string, old?: string) => {
    setBusy(true);
    try {
      await api('/entities', { method: 'POST', body: JSON.stringify({ kind, name }) });
      await client.invalidateQueries({ queryKey: ['entities'] });
      if (old === undefined) set(props.multi ? [...new Set([...values, name])] : [name]);
      onCreated?.();
      setSearch('');
      toast(`Added ${name}. Save to link it.`);
    } catch (e) { toast((e as Error).message, 'red'); }
    setBusy(false);
  };
  const pick = (next: string[]) => {
    const add = next.find((v) => v.startsWith(ADD));
    if (add) void create(add.slice(ADD.length) as EntityKind, query);
    else set(next);
  };

  const common = {
    label, description, data, disabled: busy, searchable: true, onSearchChange: setSearch,
    nothingFoundMessage: 'No match',
    filter: ({ options, search: s }: { options: any[]; search: string }) => {
      const q = !props.multi && s === props.value ? '' : fold(s);
      return options.filter((o) => o.value.startsWith(ADD) || !q || [o.label, ...(aliases.get(o.value) ?? [])].some((t) => fold(t).includes(q)));
    },
  };
  const unmatched = list.data ? values.filter((v) => !known(v)) : [];
  return (
    <Stack gap={4}>
      {props.multi
        ? <MultiSelect {...common} value={values} searchValue={search} maxValues={maxValues} hidePickedOptions onChange={pick} />
        : <Select {...common} value={props.value || null} clearable onChange={(v) => pick(v ? [v] : [])} />}
      {!!unmatched.length && (
        <Group gap={4}>
          {unmatched.flatMap((v) => kinds.map((k) => (
            <Button key={`${v}:${k}`} size="compact-xs" variant="subtle" loading={busy} onClick={() => void create(k, v, v)}>Add “{v}” as new {k}</Button>
          )))}
        </Group>
      )}
    </Stack>
  );
}

// Existing projects by title; the values are slugs.
export function ProjectsPicker({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  const list = useQuery({ queryKey: ['projects', 'picker'], queryFn: () => api<{ projects: { slug: string; title: string }[] }>('/projects?limit=200') });
  const all = list.data?.projects ?? [];
  const data = [
    ...all.map((p) => ({ value: p.slug, label: p.title })),
    ...value.filter((s) => !all.some((p) => p.slug === s)).map((s) => ({ value: s, label: s })),
  ];
  return <MultiSelect label={label} searchable hidePickedOptions data={data} value={value} onChange={onChange} nothingFoundMessage="No match" />;
}

export type SuggestField = 'paper_tags' | 'paper_venues' | 'note_tags' | 'places';
export function useSuggest(field: SuggestField): string[] {
  const q = useQuery({ queryKey: ['suggest', field], queryFn: () => api<{ values: string[] }>(`/suggest?field=${field}`), staleTime: 30_000 });
  return q.data?.values ?? [];
}

type TextProps = { field: SuggestField; value: string; onChange: (v: string) => void; label?: string; description?: string; required?: boolean; maxLength?: number };
export function SuggestInput({ field, ...rest }: TextProps) {
  return <Autocomplete {...rest} data={useSuggest(field)} limit={50} />;
}

export function SuggestTags({ field, ...rest }: { field: SuggestField; value: string[]; onChange: (v: string[]) => void; label?: string }) {
  return <TagsInput {...rest} data={useSuggest(field)} splitChars={[',']} acceptValueOnBlur />;
}
