import { Button, Card, Group, Modal, Select, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { KeyboardEvent, RefObject, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { ENTITY_KINDS, Item, itemsFor, Menu, menuAt } from '../pages/noteMenus';
import { toast } from './records';

// Creates the note or entity a [[link]] names. Returns the note id (nothing for an entity; 409 = it already exists).
export async function createThing(name: string, kind: string): Promise<number | undefined> {
  let id: number | undefined;
  if (kind === 'note') id = (await api<{ id: number }>('/notes', { method: 'POST', body: JSON.stringify({ title: name, body: '' }) })).id;
  else {
    try { await api('/entities', { method: 'POST', body: JSON.stringify({ kind, name }) }); } catch (e) { if (!(e instanceof ApiError && e.status === 409)) throw e; }
  }
  toast(`Created ${name}`);
  return id;
}

export interface Creating { target: string; kind: string }
export function CreateThingModal({ create, onChange, onCreate }: { create: Creating | null; onChange: (c: Creating | null) => void; onCreate: (c: Creating) => Promise<void> }) {
  return (
    <Modal opened={!!create} onClose={() => onChange(null)} title={`Create “${create?.target}”?`}>
      <Stack>
        <Text size="sm">Nothing has this name yet.</Text>
        <Select label="Create as" allowDeselect={false} value={create?.kind ?? 'note'} onChange={(kind) => create && onChange({ ...create, kind: kind ?? 'note' })}
          data={[{ value: 'note', label: 'Note' }, ...ENTITY_KINDS.map((k) => ({ value: k, label: `Entity: ${k}` }))]} />
        <Group justify="flex-end">
          <Button onClick={async () => { if (!create) return; try { await onCreate(create); onChange(null); } catch (e) { toast((e as Error).message, 'red'); } }}>Create</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// The [[ and / menus on a markdown textarea. `setBody` gets the whole new text; `make` creates a picked page.
export function useWikiMenus({ area, body, setBody, selfId, make, disabled }: {
  area: RefObject<HTMLTextAreaElement>; body: () => string; setBody: (v: string) => void; selfId: () => number | null;
  make: (name: string, kind: string) => Promise<void>; disabled?: boolean;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState(0);
  const [entityKind, setEntityKind] = useState('person');
  // "/ New entity": the name is asked for, then linked where the command was typed
  const [naming, setNaming] = useState<{ at: number; name: string } | null>(null);
  const addEntity = async () => {
    const name = naming?.name.replace(/[|[\]\n]+/g, ' ').trim();
    if (!naming || !name) return;
    try { await make(name, entityKind); } catch (e) { toast((e as Error).message, 'red'); return; }
    setNaming(null);
    splice(naming.at, naming.at, `[[${name}]]`);
  };

  useEffect(() => {
    if (!menu) { setItems([]); return; }
    let current = true;
    const t = window.setTimeout(async () => {
      const found = await itemsFor(menu, selfId()).catch(() => []);
      if (current) { setItems(found); setActive(0); }
    }, 120);
    return () => { current = false; window.clearTimeout(t); };
  }, [menu]);

  // Replaces [from, to) in the text and puts the caret there.
  const splice = (from: number, to: number, text: string, selectFrom = text.length, selectTo = selectFrom) => {
    const now = body();
    setBody(now.slice(0, from) + text + now.slice(to));
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(from + selectFrom, from + selectTo); });
  };

  const accept = async (it: Item) => {
    const el = area.current;
    if (!menu || !el) return;
    const from = menu.start;
    const pos = el.selectionStart;
    setMenu(null);
    try {
      if (it.createNote) await make(it.createNote, 'note');
      if (it.createEntity) await make(it.createEntity, entityKind);
    } catch (e) { toast((e as Error).message, 'red'); return; }
    const skip = menu.type === 'link' && el.value.slice(pos, pos + 2) === ']]' ? 2 : 0;
    splice(from, pos + skip, it.insert, it.caret ?? it.insert.length);
    if (it.newEntity) { setNaming({ at: from, name: '' }); return; }
    // "Link to trip" and friends open the [[ list straight away
    if (menu.type === 'slash' && it.insert.startsWith('[[')) setMenu({ type: 'link', start: from, query: it.insert.slice(2) });
  };

  return {
    splice,
    typed: (el: HTMLTextAreaElement) => setMenu(disabled ? null : menuAt(el.value, el.selectionStart)),
    blur: () => { window.setTimeout(() => { if (document.activeElement !== area.current) setMenu(null); }, 150); },
    // true when the open menu used the key
    key: (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!menu || !items.length) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
      else if (e.key === 'Enter' || e.key === 'Tab') accept(items[active]);
      else if (e.key === 'Escape') { e.stopPropagation(); setMenu(null); }
      else return false;
      e.preventDefault();
      return true;
    },
    popup: <>
      <Modal opened={!!naming} onClose={() => setNaming(null)} title="New entity">
        <Stack>
          <TextInput label="Name" maxLength={120} data-autofocus value={naming?.name ?? ''} onChange={(e) => { const name = e.currentTarget.value; setNaming((n) => n && { ...n, name }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEntity(); } }} />
          <Select label="Kind" allowDeselect={false} value={entityKind} onChange={(v) => setEntityKind(v ?? 'person')} data={ENTITY_KINDS} />
          <Group justify="flex-end"><Button disabled={!naming?.name.trim()} onClick={addEntity}>Create</Button></Group>
        </Stack>
      </Modal>
      {menu && !!items.length && (
      <Card padding={4} role="listbox" aria-label="Suggestions">
        {items.map((it, i) => (
          <UnstyledButton key={`${it.label}-${i}`} role="option" aria-selected={i === active} p={6} bg={i === active ? 'var(--mantine-color-default-hover)' : undefined}
            onMouseDown={(e) => { e.preventDefault(); accept(it); }} onMouseEnter={() => setActive(i)}>
            <Group justify="space-between" wrap="nowrap"><Text size="sm">{it.label}</Text><Text size="xs" c="dimmed">{it.hint ?? (it.createEntity ? entityKind : '')}</Text></Group>
          </UnstyledButton>
        ))}
        {items.some((it) => it.createEntity) && (
          <Group gap={4} p={4} onMouseDown={(e) => e.preventDefault()}>
            <Text size="xs" c="dimmed">New entity kind:</Text>
            {ENTITY_KINDS.map((k) => <Button key={k} size="compact-xs" variant={k === entityKind ? 'light' : 'subtle'} onClick={() => setEntityKind(k)}>{k}</Button>)}
          </Group>
        )}
      </Card>
      )}
    </>,
  };
}
