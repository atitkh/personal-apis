import { Badge, Group, UnstyledButton } from '@mantine/core';
import { useState } from 'react';
import { explain } from '../shell/scopeCatalogue';

const SHOWN = 8;

/** One badge per domain (what can be done there), writes first; the raw scopes are in each badge's tooltip. */
export function ScopeSummary({ scopes }: { scopes: string[] }) {
  const [all, setAll] = useState(false);
  const by = new Map<string, { title: string; write: boolean; scopes: string[] }>();
  for (const s of scopes) {
    const e = explain(s);
    const domain = s.split(':')[0];
    const d = by.get(domain) || { title: s === '*' ? 'Everything' : e.title, write: false, scopes: [] };
    d.write = d.write || !!e.write || s === '*';
    d.scopes.push(s);
    by.set(domain, d);
  }
  const list = [...by.values()].sort((a, b) => Number(b.write) - Number(a.write) || a.title.localeCompare(b.title));
  if (!list.length) return null;
  return (
    <Group gap={6}>
      {(all ? list : list.slice(0, SHOWN)).map((d) => (
        <Badge key={d.title} variant="light" color={d.write ? 'orange' : 'brand'} tt="none" title={d.scopes.join(', ')}>{d.title} · {d.write ? 'write' : 'read'}</Badge>
      ))}
      {list.length > SHOWN && (
        <UnstyledButton fz="xs" c="dimmed" aria-expanded={all} onClick={(e) => { e.stopPropagation(); setAll(!all); }}>{all ? 'Show fewer' : `+${list.length - SHOWN} more`}</UnstyledButton>
      )}
    </Group>
  );
}
