import { Alert, Autocomplete, Button, Card, Drawer, Group, Modal, Select, SimpleGrid, Skeleton, Stack, TagsInput, Text, Textarea, TextInput, UnstyledButton } from '@mantine/core';
import { IconArrowLeft, IconHistory, IconPin, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyboardEvent as ReactKey, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { fillKnown, keyOf, Known, Linked, Markdown, Wikilinks, wikiTargets } from '../components/notes';
import { Ask, ConfirmModal, DeleteModal, Doomed, History, Revision, toast, when } from '../components/records';
import { ENTITY_KINDS, Item, itemsFor, Menu, menuAt } from './noteMenus';
import { purgeNote } from './Notes';

interface Draft { title: string; body: string; kind: string; tags: string[]; pinned: boolean }
interface Note extends Draft { id: number; rev: number; removed?: boolean; revisions?: number; updated_at: string; updated_by: string; wikilinks?: Wikilinks }

const KINDS = ['note', 'daily', 'inbox', 'meeting'];
const AUTOSAVE_MS = 1500;
const clean = (d: Draft): Draft => ({ title: d.title.trim().replace(/\s+/g, ' ') || 'Untitled', body: d.body, kind: d.kind.trim().toLowerCase() || 'note', tags: d.tags, pinned: !!d.pinned });
const same = (a: Draft, b: Draft) => JSON.stringify(clean(a)) === JSON.stringify(clean(b));
const post = (body?: unknown) => ({ method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });

// Same line as the markdown parser counts: flips "- [ ]" and "- [x]".
function toggleTask(src: string, line: number) {
  const lines = src.split('\n');
  const m = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\](?=\s|$)/.exec(lines[line] ?? '');
  if (!m) return null;
  lines[line] = `${m[1]}[${m[2] === ' ' ? 'x' : ' '}]${lines[line].slice(m[0].length)}`;
  return lines.join('\n');
}

export function NoteEditor() {
  const { id = '' } = useParams();
  const location = useLocation();
  // A first save moves /notes/new to /notes/N without starting the editor over.
  const kept = (location.state as { keep?: boolean } | null)?.keep;
  const [visit, setVisit] = useState({ id, n: 0 });
  if (visit.id !== id) setVisit({ id, n: visit.id === 'new' && kept ? visit.n : visit.n + 1 });
  return <Loader key={visit.n} id={id} />;
}

function Loader({ id }: { id: string }) {
  const [first] = useState(id);
  const [loads, setLoads] = useState(0);
  const isNew = first === 'new';
  const note = useQuery({ queryKey: ['note', first, loads], queryFn: () => api<Note>(`/notes/${encodeURIComponent(first)}`), enabled: !isNew, gcTime: 0, staleTime: Infinity });
  if (note.error) return <Alert color="red" title="This note could not be opened">{(note.error as Error).message} <Link to="/notes">Back to notes</Link></Alert>;
  if (!isNew && !note.data) return <Skeleton h={300} />;
  return <Editor key={loads} note={note.data ?? null} reload={() => setLoads((n) => n + 1)} />;
}

function Editor({ note, reload }: { note: Note | null; reload: () => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const [start] = useState<Draft>(() => (note
    ? { title: note.title, body: note.body, kind: note.kind, tags: note.tags, pinned: note.pinned }
    : { title: (params.get('title') ?? '').slice(0, 160), body: '', kind: params.get('kind') || 'note', tags: params.get('tag') ? [params.get('tag')!] : [], pinned: false }));
  const [draft, setDraft] = useState(start);
  const [noteId, setNoteId] = useState<number | null>(note?.id ?? null);
  const [status, setStatus] = useState(note ? 'Saved' : 'New note');
  const removed = !!note?.removed;
  const live = useRef({ draft: start, saved: start, id: note?.id ?? null, saving: null as Promise<boolean> | null, timer: 0, alive: true });
  const [ask, setAsk] = useState<Ask | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [create, setCreate] = useState<{ target: string; kind: string } | null>(null);
  const [revsOpen, setRevsOpen] = useState(false);
  const [viewRev, setViewRev] = useState<number | null>(null);
  const [known] = useState<Known>(() => { const m: Known = new Map(); fillKnown(m, note?.wikilinks); return m; });
  const [, setResolved] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState(0);
  const [entityKind, setEntityKind] = useState('person');

  const facets = useQuery({ queryKey: ['notes', 'facets'], queryFn: () => api<{ kinds: { kind: string }[]; tags: { tag: string }[] }>('/notes/facets') });
  const history = useQuery({ queryKey: ['note-history', noteId, status], queryFn: () => api<{ revisions: (Revision & { title: string })[] }>(`/notes/${noteId}/history`), enabled: revsOpen && !!noteId });
  const old = useQuery({ queryKey: ['note-rev', noteId, viewRev], queryFn: () => api<Note>(`/notes/${noteId}?rev=${viewRev}`), enabled: !!viewRev && !!noteId });

  const dirty = () => !removed && !same(live.current.draft, live.current.saved);
  const fail = (e: unknown) => toast((e as Error).message, 'red');

  // explicit: Save button or Ctrl+S (always keeps a revision). force: save unchanged text to bring links in line.
  const save = async (explicit: boolean, force = false): Promise<boolean> => {
    const s = live.current;
    if (removed) return true;
    window.clearTimeout(s.timer);
    if (s.saving) { await s.saving; return save(explicit, force); }
    const now = clean(s.draft);
    if (!s.id && !now.body && !s.draft.title.trim() && !now.tags.length) return true;
    if (s.id && !explicit && !force && same(now, s.saved)) return true;
    setStatus('Saving…');
    s.saving = (async () => {
      try {
        const created = !s.id;
        const r = created
          ? await api<{ id: number; unresolved?: string[] }>('/notes', post(now))
          : await api<{ id: number; unresolved?: string[] }>(`/notes/${s.id}`, { method: 'PATCH', body: JSON.stringify({ ...now, autosave: !explicit }) });
        s.saved = now;
        fillKnown(known, { unresolved: r.unresolved });
        if (created) {
          s.id = r.id;
          setNoteId(r.id);
          if (s.alive) navigate(`/notes/${r.id}`, { replace: true, state: { keep: true } });
        }
        setStatus('Saved');
        client.invalidateQueries({ queryKey: ['notes'] });
        client.invalidateQueries({ queryKey: ['links', 'notes', s.id] });
        return true;
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) { setStatus('Not saved'); fail(e); }
        return false;
      } finally {
        s.saving = null;
      }
    })();
    return s.saving;
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const change = (patch: Partial<Draft>) => {
    if (removed) return;
    const s = live.current;
    s.draft = { ...s.draft, ...patch };
    setDraft(s.draft);
    setStatus('Unsaved changes');
    window.clearTimeout(s.timer);
    s.timer = window.setTimeout(() => saveRef.current(false), AUTOSAVE_MS);
  };

  // Leaving with unsaved text saves it first; if that fails you are asked.
  useEffect(() => {
    const s = live.current;
    s.alive = true;
    const unload = (e: BeforeUnloadEvent) => { if (dirty() || s.saving) { e.preventDefault(); e.returnValue = ''; } };
    const click = async (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
      const href = link?.getAttribute('href') ?? '';
      if (!/^(#\/|\/)/.test(href) || link?.target === '_blank' || e.ctrlKey || e.metaKey || (!dirty() && !s.saving)) return;
      e.preventDefault();
      e.stopPropagation();
      const go = () => { s.saved = s.draft; window.location.assign(href); };
      if (await saveRef.current(false)) go();
      else setAsk({ title: 'Leave without saving?', body: 'The latest changes could not be saved.', confirm: 'Leave', danger: true, run: go });
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => {
      s.alive = false;
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
      window.clearTimeout(s.timer);
      // Back button or Cmd+K: nothing left to ask with, so save on the way out.
      if (dirty()) saveRef.current(false);
    };
  }, []);

  // Look up what the [[links]] in the preview point at.
  const previewBody = draft.body;
  useEffect(() => {
    const t = window.setTimeout(async () => {
      const targets = wikiTargets(previewBody).filter((x) => !known.has(keyOf(x)));
      if (!targets.length) return;
      try {
        const w = await api<Wikilinks>('/notes/resolve', post({ id: live.current.id ?? 0, targets }));
        fillKnown(known, w);
        setResolved((n) => n + 1);
      } catch { /* the preview keeps showing them as plain text */ }
    }, 350);
    return () => window.clearTimeout(t);
  }, [previewBody, known]);

  useEffect(() => {
    if (!menu) { setItems([]); return; }
    let current = true;
    const t = window.setTimeout(async () => {
      const found = await itemsFor(menu, live.current.id).catch(() => []);
      if (current) { setItems(found); setActive(0); }
    }, 120);
    return () => { current = false; window.clearTimeout(t); };
  }, [menu]);

  // Replaces [from, to) in the text and puts the caret there.
  const splice = (from: number, to: number, text: string, selectFrom = text.length, selectTo = selectFrom) => {
    const body = live.current.draft.body;
    change({ body: body.slice(0, from) + text + body.slice(to) });
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(from + selectFrom, from + selectTo); });
  };
  const surround = (pre: string, post_: string, placeholder: string) => {
    const el = area.current;
    if (!el || removed) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    const text = value.slice(a, b) || placeholder;
    splice(a, b, `${pre}${text}${post_}`, pre.length, pre.length + text.length);
  };
  const prefix = (mark: string) => {
    const el = area.current;
    if (!el || removed) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    const from = value.lastIndexOf('\n', a - 1) + 1;
    const end = value.indexOf('\n', b);
    const to = end < 0 ? value.length : end;
    const lines = value.slice(from, to).split('\n');
    const all = lines.every((l) => l.startsWith(mark));
    const out = lines.map((l) => (all ? l.slice(mark.length) : l.startsWith(mark) ? l : mark + l)).join('\n');
    splice(from, to, out);
  };

  const makeThing = async (name: string, kind: string) => {
    if (kind === 'note') {
      const r = await api<{ id: number }>('/notes', post({ title: name, body: '' }));
      known.set(keyOf(name), { domain: 'notes', id: r.id, title: name });
    } else {
      try { await api('/entities', post({ kind, name })); } catch (e) { if (!(e instanceof ApiError && e.status === 409)) throw e; }
      known.delete(keyOf(name));
    }
    toast(`Created ${name}`);
    setResolved((n) => n + 1);
  };

  const accept = async (it: Item) => {
    const el = area.current;
    if (!menu || !el) return;
    const from = menu.start;
    const pos = el.selectionStart;
    setMenu(null);
    try {
      if (it.createNote) await makeThing(it.createNote, 'note');
      if (it.createEntity) await makeThing(it.createEntity, entityKind);
    } catch (e) { fail(e); return; }
    const skip = menu.type === 'link' && el.value.slice(pos, pos + 2) === ']]' ? 2 : 0;
    splice(from, pos + skip, it.insert, it.caret ?? it.insert.length);
    // "Link to trip" and friends open the [[ list straight away
    if (menu.type === 'slash' && it.insert.startsWith('[[')) setMenu({ type: 'link', start: from, query: it.insert.slice(2) });
  };

  const onKeyDown = (e: ReactKey<HTMLTextAreaElement>) => {
    if (menu && items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(items[active]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMenu(null); return; }
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); surround('**', '**', 'bold'); }
    else if (k === 'i') { e.preventDefault(); surround('*', '*', 'italic'); }
    else if (k === 'k') { e.preventDefault(); e.stopPropagation(); surround('[', '](https://)', 'text'); }
  };

  const trashIt = async () => {
    if (!(await save(true))) return;
    setAsk({
      title: 'Move this note to the trash?', body: 'It leaves lists, links and search. You can put it back, or delete it for good from the trash.', confirm: 'Move to trash', danger: true,
      run: async () => {
        try { await api(`/notes/${live.current.id}/trash`, post()); live.current.saved = live.current.draft; toast('Moved to trash'); client.invalidateQueries({ queryKey: ['notes'] }); navigate('/notes'); } catch (e) { fail(e); }
      },
    });
  };
  const untrash = async () => {
    try { await api(`/notes/${noteId}/untrash`, post()); toast('Note put back'); client.invalidateQueries({ queryKey: ['notes'] }); reload(); } catch (e) { fail(e); }
  };
  const restore = (rev: number) => setAsk({
    title: `Restore revision ${rev}?`, body: 'The note goes back to how it was then. What it says now is kept as a revision.', confirm: 'Restore',
    run: async () => {
      try { await api(`/notes/${noteId}/restore`, post({ rev })); live.current.saved = live.current.draft; toast(`Restored revision ${rev}`); client.invalidateQueries({ queryKey: ['notes'] }); reload(); } catch (e) { fail(e); }
    },
  });
  const openRevisions = async () => { if (await save(true)) { setViewRev(null); setRevsOpen(true); } };

  const tools: [string, string, () => void][] = [
    ['B', 'Bold (Ctrl+B)', () => surround('**', '**', 'bold')], ['I', 'Italic (Ctrl+I)', () => surround('*', '*', 'italic')],
    ['H', 'Heading', () => prefix('## ')], ['•', 'Bulleted list', () => prefix('- ')], ['1.', 'Numbered list', () => prefix('1. ')], ['☐', 'Task list', () => prefix('- [ ] ')],
    ['Link', 'Link (Ctrl+K)', () => surround('[', '](https://)', 'text')], ['</>', 'Code', () => surround('`', '`', 'code')], ['❝', 'Quote', () => prefix('> ')],
  ];

  return (
    <Stack onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(true); } }}>
      <Group justify="space-between">
        <Button component={Link} to="/notes" variant="subtle" color="gray" leftSection={<IconArrowLeft size={16} />}>Notes</Button>
        <Group gap="xs">
          <Text size="sm" c={status === 'Not saved' ? 'red' : 'dimmed'} role="status">{status}</Text>
          {!removed && <Button variant={draft.pinned ? 'light' : 'default'} aria-pressed={draft.pinned} leftSection={<IconPin size={16} />} onClick={() => change({ pinned: !draft.pinned })}>{draft.pinned ? 'Pinned' : 'Pin'}</Button>}
          {noteId && <Button variant="default" leftSection={<IconHistory size={16} />} onClick={openRevisions}>Revisions</Button>}
          {noteId && !removed && <Button variant="default" leftSection={<IconTrash size={16} />} onClick={trashIt}>Delete</Button>}
          {!removed && <Button onClick={() => save(true)}>{status === 'Not saved' ? 'Retry' : 'Save'}</Button>}
        </Group>
      </Group>
      {removed && (
        <Alert color="yellow" title="This note is in the trash. It is hidden from lists and links.">
          <Group gap="xs">
            <Button size="compact-sm" onClick={untrash}>Put back</Button>
            <Button size="compact-sm" color="red" variant="light" onClick={async () => { const d = await purgeNote(noteId!); if (d) setDoomed({ ...d, after: () => navigate('/notes') }); }}>Delete permanently</Button>
          </Group>
        </Alert>
      )}
      <TextInput aria-label="Title" size="lg" placeholder="Untitled" maxLength={160} readOnly={removed} value={draft.title} autoFocus={!note && !start.title} onChange={(e) => change({ title: e.currentTarget.value })} />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <Autocomplete label="Kind" maxLength={20} readOnly={removed} value={draft.kind} data={[...new Set([...KINDS, ...(facets.data?.kinds ?? []).map((k) => k.kind)])]} onChange={(kind) => change({ kind })} />
        <TagsInput label="Tags" placeholder="Add tag" maxTags={20} maxLength={30} readOnly={removed} value={draft.tags} data={(facets.data?.tags ?? []).map((t) => t.tag)}
          onChange={(tags) => change({ tags: [...new Set(tags.map((t) => t.normalize('NFKC').trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-')).filter(Boolean))] })} />
      </SimpleGrid>
      {!removed && <Group gap={4} role="toolbar" aria-label="Formatting">{tools.map(([text, label, run]) => <Button key={label} size="compact-sm" variant="default" title={label} aria-label={label} onClick={run}>{text}</Button>)}</Group>}
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Stack gap={4}>
          <Textarea ref={area} aria-label="Note text (markdown)" placeholder="Write here. [[ links a note or record, / opens commands." autosize minRows={18} readOnly={removed} value={draft.body}
            onChange={(e) => { change({ body: e.currentTarget.value }); setMenu(removed ? null : menuAt(e.currentTarget.value, e.currentTarget.selectionStart)); }}
            onKeyDown={onKeyDown} onBlur={() => window.setTimeout(() => { if (document.activeElement !== area.current) setMenu(null); }, 150)} />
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
        </Stack>
        <Card aria-label="Preview">
          {draft.body.trim()
            ? <Markdown body={draft.body} known={known} onMissing={removed ? undefined : (target) => setCreate({ target, kind: 'note' })}
                onToggleTask={removed ? undefined : (line) => { const body = toggleTask(live.current.draft.body, line); if (body != null) change({ body }); }} />
            : <Text size="sm" c="dimmed">Nothing to preview yet.</Text>}
        </Card>
      </SimpleGrid>
      {note && <Text size="xs" c="dimmed">Last changed by {note.updated_by === 'admin' ? 'you' : `agent ${note.updated_by}`} {when(note.updated_at)}</Text>}
      {noteId && <Linked domain="notes" id={noteId} />}

      <Drawer opened={revsOpen} onClose={() => setRevsOpen(false)} position="right" size="lg" title="Revisions">
        <Stack>
          {history.error && <Text c="red">{(history.error as Error).message}</Text>}
          {old.data && (
            <Card withBorder>
              <Text fw={600} mb="xs">Revision {viewRev}: {old.data.title}</Text>
              <Markdown body={old.data.body} known={known} />
            </Card>
          )}
          {history.data && <History history={history.data.revisions} onRestore={restore} onCompare={setViewRev} />}
          <Text size="xs" c="dimmed">Compare shows how the note read at that revision.</Text>
        </Stack>
      </Drawer>
      <Modal opened={!!create} onClose={() => setCreate(null)} title={`Create “${create?.target}”?`}>
        <Stack gap="sm">
          <Text size="sm">Nothing is called that yet. A note is a page of your own; an entity is something your records can point at.</Text>
          <Select label="Create as" allowDeselect={false} value={create?.kind ?? 'note'} onChange={(kind) => create && setCreate({ ...create, kind: kind ?? 'note' })}
            data={[{ value: 'note', label: 'Note' }, ...ENTITY_KINDS.map((k) => ({ value: k, label: `Entity: ${k}` }))]} />
          <Group justify="flex-end">
            <Button onClick={async () => { if (!create) return; try { await makeThing(create.target, create.kind); setCreate(null); await save(false, true); } catch (e) { fail(e); } }}>Create</Button>
          </Group>
        </Stack>
      </Modal>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
      <DeleteModal doomed={doomed} queryKey="notes" onClose={() => setDoomed(null)} />
    </Stack>
  );
}
