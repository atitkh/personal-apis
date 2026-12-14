import { api } from '../api';
import { DOMAIN_WORD, searchRecords } from '../components/notes';

// What the editor offers after [[ (notes, entities, records) and after / at the start of a line (commands).
export const ENTITY_KINDS = ['person', 'project', 'organization', 'topic', 'other'];

export interface Item { label: string; hint?: string; insert: string; caret?: number; createNote?: string; createEntity?: string; newEntity?: boolean }
export interface Menu { start: number; type: 'link' | 'slash'; query: string }

type Rec = Record<string, string | number | null | undefined>;
const PICK: Record<string, { path: string; title: (x: Rec) => string; hint: (x: Rec) => unknown }> = {
  trips: { path: '/trips?limit=200', title: (x) => String(x.title ?? ''), hint: (x) => x.start_date ?? x.kind },
  places: { path: '/places', title: (x) => String(x.label ?? ''), hint: (x) => x.kind },
  flights: { path: '/flights?limit=200', title: (x) => `${x.airline_iata ?? ''} ${x.flight_number ?? ''} ${x.origin_iata ?? ''} to ${x.dest_iata ?? ''}`.replace(/\s+/g, ' ').trim(), hint: (x) => x.dep_local_date },
  deadlines: { path: '/deadlines?status=active&limit=200', title: (x) => String(x.title ?? ''), hint: (x) => x.due_date },
  wardrobe: { path: '/wardrobe/items?limit=200', title: (x) => String(x.name ?? ''), hint: (x) => x.category },
};

const today = () => new Date().toLocaleDateString('en-CA');
const COMMANDS: [label: string, words: string, text: () => string, caret?: number][] = [
  ['Link to trip', 'trip journey travel link', () => '[[trips:'],
  ['Link to place', 'place location link', () => '[[places:'],
  ['Link to flight', 'flight plane link', () => '[[flights:'],
  ['Link to deadline', 'deadline due renewal link', () => '[[deadlines:'],
  ['Link to clothing item', 'wardrobe clothes clothing item shirt link', () => '[[wardrobe:'],
  ["Today's date", 'today date', today],
  ['Task list', 'task todo checkbox list', () => '- [ ] '],
  ['Heading 1', 'heading title h1', () => '# '],
  ['Heading 2', 'heading h2', () => '## '],
  ['Heading 3', 'heading h3', () => '### '],
  ['Code block', 'code fence', () => '```\n\n```', 4],
  ['Quote', 'quote blockquote', () => '> '],
  ['Divider', 'divider rule line hr', () => '---\n'],
];

export function menuAt(value: string, pos: number): Menu | null {
  const before = value.slice(0, pos);
  const lineStart = before.lastIndexOf('\n') + 1;
  const slash = /^\/([A-Za-z0-9 ]{0,20})$/.exec(before.slice(lineStart));
  if (slash) return { type: 'slash', start: lineStart, query: slash[1] };
  const link = /\[\[([^[\]\n|]{0,100})$/.exec(before);
  return link ? { type: 'link', start: link.index, query: link[1] } : null;
}

const cleanTitle = (t: string) => t.replace(/[|[\]\n]+/g, ' ').replace(/\s+/g, ' ').trim();

export async function itemsFor(menu: Menu, selfId: number | null): Promise<Item[]> {
  const query = menu.query.trim();
  const low = query.toLowerCase();
  if (menu.type === 'slash') {
    return COMMANDS.filter(([label, words]) => !low || label.toLowerCase().includes(low) || words.includes(low))
      .map(([label, , text, caret]) => ({ label, insert: text(), caret }) as Item)
      .concat(!low || 'new entity person project organization topic'.includes(low) ? [{ label: 'New entity', insert: '', newEntity: true }] : []);
  }
  const self = (domain: string, id: string | number) => domain === 'notes' && String(id) === String(selfId);
  const scoped = /^([a-z]+):(.*)$/i.exec(query);
  const pick = scoped ? PICK[scoped[1].toLowerCase()] : undefined;
  let found: { domain: string; id: string | number; title: string; hint?: unknown }[] = [];
  if (scoped && pick) {
    const domain = scoped[1].toLowerCase();
    const r = await api<Record<string, Rec[]>>(pick.path);
    const q = scoped[2].trim().toLowerCase();
    found = (r[domain] ?? r.items ?? []).map((x) => ({ domain, id: String(x.id), title: pick.title(x), hint: pick.hint(x) }))
      .filter((x) => x.title && (!q || x.title.toLowerCase().includes(q)));
  } else if (!query) {
    const r = await api<{ notes: { id: number; title: string; kind: string }[] }>('/notes?limit=8');
    found = r.notes.map((n) => ({ domain: 'notes', id: n.id, title: n.title, hint: n.kind }));
  } else if (/[\p{L}\p{N}]/u.test(query)) {
    const rank = (t: string) => (t.toLowerCase() === low ? 0 : t.toLowerCase().startsWith(low) ? 1 : t.toLowerCase().includes(low) ? 2 : 3);
    const order = (d: string) => (d === 'notes' ? 0 : d === 'entities' ? 1 : 2);
    found = (await searchRecords(query)).map((x) => ({ ...x, hint: x.kind ?? x.date })).sort((a, b) => rank(a.title) - rank(b.title) || order(a.domain) - order(b.domain));
  }
  found = found.filter((x) => !self(x.domain, x.id)).slice(0, 8);
  const named = (x: { domain: string }) => x.domain === 'notes' || x.domain === 'entities';
  const items: Item[] = found.map((x) => {
    const dup = found.filter((y) => named(y) && y.title.toLowerCase() === x.title.toLowerCase()).length > 1;
    const plain = named(x) && !dup && !/[|[\]]/.test(x.title);
    return { label: x.title, hint: [DOMAIN_WORD[x.domain] ?? x.domain, x.hint].filter(Boolean).join(' · '), insert: plain ? `[[${x.title}]]` : `[[${x.domain}:${x.id}|${cleanTitle(x.title) || x.id}]]` };
  });
  const typed = cleanTitle(query);
  if (typed && !scoped && !found.some((x) => named(x) && x.title.toLowerCase() === typed.toLowerCase())) {
    items.push({ label: `Create note “${typed}”`, insert: `[[${typed}]]`, createNote: typed });
    items.push({ label: `Create entity “${typed}”`, insert: `[[${typed}]]`, createEntity: typed });
  }
  return items;
}
