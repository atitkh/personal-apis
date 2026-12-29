import { Anchor, Badge, Button, Group, Modal, Radio, Stack, Text, TextInput, TypographyStylesProvider as Typography } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import { Link } from 'react-router-dom';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { toast, useAct } from './records';
import { SectionCard } from './ui';

export const DOMAIN_WORD: Record<string, string> = { vehicles: 'Vehicle', notes: 'Note', entities: 'Entity', trips: 'Trip', places: 'Place', flights: 'Flight', deadlines: 'Deadline', digests: 'Digest', preferences: 'Preference', lifelog: 'Lifelog', portfolio: 'Portfolio', projects: 'Project', papers: 'Paper', wardrobe: 'Wardrobe item', agent_tasks: 'Agent task' };
export const keyOf = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

// Where a record opens: a page of this app, or (for pages not rebuilt yet) the old dashboard.
export function recordHref(domain: string, id: string | number): string {
  const i = encodeURIComponent(String(id));
  if (domain === 'notes') return `#/notes/${i}`;
  if (domain === 'entities' || domain === 'machines') return `#/${domain}/${i}`;
  if (['deadlines', 'trips', 'flights', 'places', 'preferences'].includes(domain)) return `#/${domain}?id=${i}`;
  if (domain === 'projects' || domain === 'papers') return `#/${domain}/${i}`;
  if (domain === 'vehicles') return `#/vehicles/${i}`;
  if (domain === 'wardrobe') return `#/wardrobe/${i}`;
  if (domain === 'agent_tasks') return `#/agent-tasks?id=${i}`;
  if (domain === 'digests') return `/admin/#/digests/${String(id).split('/').map(encodeURIComponent).join('/')}`;
  if (domain === 'lifelog') return `/admin/#/lifelog/episode/${i}`;
  return `/admin/#/${encodeURIComponent(domain)}/${i}`;
}

export interface Wikilinks { resolved?: { target: string; domain: string; id: string | number; title: string }[]; unresolved?: string[] }
export type Known = Map<string, { missing?: boolean; domain?: string; id?: string | number; title?: string }>;
export function fillKnown(known: Known, w?: Wikilinks) {
  for (const r of w?.resolved ?? []) known.set(keyOf(r.target), r);
  for (const u of w?.unresolved ?? []) known.set(keyOf(u), { missing: true });
}

interface MdNode { type: string; value?: string; url?: string; children?: MdNode[] }
const WIKI = /\[\[([^[\]\n]{1,400})\]\]/g;

// Turns [[target|label]] in plain text into links with a wiki: address (code is left alone).
function split(node: MdNode) {
  if (!node.children || node.type === 'link') return;
  node.children = node.children.flatMap((c) => {
    if (c.type !== 'text') { split(c); return [c]; }
    const out: MdNode[] = [];
    const text = c.value ?? '';
    let last = 0;
    for (const m of text.matchAll(WIKI)) {
      const [target, ...rest] = m[1].split('|');
      if (!target.trim()) continue;
      if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) });
      out.push({ type: 'link', url: `wiki:${encodeURIComponent(target.trim())}`, children: [{ type: 'text', value: rest.join('|').trim() || target.trim() }] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
    return out;
  });
}
const remarkWikilinks = () => (tree: MdNode) => split(tree);

export function wikiTargets(body: string): string[] {
  return [...new Set([...body.matchAll(WIKI)].map((m) => m[1].split('|')[0].trim()).filter(Boolean))].slice(0, 100);
}

// Raw HTML is never rendered (react-markdown's default), and images are not fetched.
export function Markdown({ body, known, onMissing, onToggleTask }: { body: string; known: Known; onMissing?: (target: string) => void; onToggleTask?: (line: number) => void }) {
  return (
    <Typography>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkWikilinks]}
        urlTransform={(url) => (url.startsWith('wiki:') ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children }) => {
            if (!href?.startsWith('wiki:')) return <Anchor href={href} {...(href?.startsWith('#') ? {} : { target: '_blank', rel: 'noreferrer noopener' })}>{children}</Anchor>;
            const target = decodeURIComponent(href.slice(5));
            const info = known.get(keyOf(target));
            if (info?.missing) {
              return <Anchor component="button" type="button" c="orange" td="underline" title={`Nothing is called ${target} yet`} onClick={() => onMissing?.(target)}>{children}</Anchor>;
            }
            if (!info?.domain) return <Text span c="dimmed">{children}</Text>;
            return <Anchor href={recordHref(info.domain, info.id!)} title={`${DOMAIN_WORD[info.domain] ?? info.domain}: ${info.title}`}>{children}</Anchor>;
          },
          img: ({ alt }) => <Text span c="dimmed">[image{alt ? `: ${alt}` : ''}]</Text>,
          input: ({ checked }) => <input type="checkbox" checked={!!checked} disabled={!onToggleTask} onChange={() => {}} />,
          li: ({ node, children, className }) => (
            <li className={className} onClick={(e) => {
              if (!(e.target instanceof HTMLInputElement)) return;
              e.stopPropagation();
              const line = node?.position?.start.line;
              if (line) onToggleTask?.(line - 1);
            }}>{children}</li>
          ),
        }}
      >{body}</ReactMarkdown>
    </Typography>
  );
}

export interface SearchRow { domain: string; id: string | number; title: string; date?: string; kind?: string }
export const searchRecords = async (q: string): Promise<SearchRow[]> => {
  const r = await api<{ groups: { domain: string; results: Omit<SearchRow, 'domain'>[] }[] }>(`/search?q=${encodeURIComponent(q.slice(0, 100))}&per_domain=5&mode=keyword`);
  return r.groups.flatMap((g) => g.results.map((x) => ({ ...x, domain: g.domain })));
};

interface LinkRow { link_id: number | null; from_field?: string; direction?: 'in' | 'out'; rel?: string; note?: string; other: { domain: string; id: string | number; title: string; date?: string } }

// A link that comes from a record's field has no id.
const rowKey = (l: LinkRow) => l.link_id ?? `${l.other.domain}:${l.other.id}:${l.from_field}`;
// Which record's field says it: an incoming link names the other end's field.
export const fieldWord = (field: string) => field.replace(/_id$/, '');
export const ownerWord = (domain: string) => (domain === 'agent_tasks' ? 'task' : (DOMAIN_WORD[domain] ?? domain).toLowerCase());

// A backlink: something else whose text mentions this record.
const isBacklink = (l: LinkRow) => l.direction === 'in' && l.rel === 'mentions';

export function Backlinks({ domain, id }: { domain: string; id: number | string }) {
  const links = useQuery({ queryKey: ['links', domain, id], queryFn: () => api<{ links: LinkRow[] }>(`/links?domain=${domain}&id=${encodeURIComponent(String(id))}`) });
  const rows = (links.data?.links ?? []).filter(isBacklink);
  return (
    <SectionCard title="Backlinks" h="auto">
      <Stack gap="xs">
        {links.error && <Text size="sm" c="red">{(links.error as Error).message}</Text>}
        {links.data && !rows.length && <Text size="sm" c="dimmed">No page mentions this one yet.</Text>}
        {rows.map((l) => (
          <Group key={rowKey(l)} gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
            <Badge variant="light" style={{ flex: 'none' }}>{DOMAIN_WORD[l.other.domain] ?? l.other.domain}</Badge>
            <Anchor size="sm" href={recordHref(l.other.domain, l.other.id)}>{l.other.title}</Anchor>
          </Group>
        ))}
      </Stack>
    </SectionCard>
  );
}

export function Linked({ domain, id, noBacklinks }: { domain: string; id: number | string; noBacklinks?: boolean }) {
  const act = useAct('links');
  const links = useQuery({ queryKey: ['links', domain, id], queryFn: () => api<{ links: LinkRow[]; hidden?: number; more?: number }>(`/links?domain=${domain}&id=${encodeURIComponent(String(id))}`) });
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState('');
  const [rel, setRel] = useState('');
  const [note, setNote] = useState('');
  const found = useQuery({ queryKey: ['search', 'link', q.trim()], queryFn: () => searchRecords(q.trim()), enabled: adding && q.trim().length >= 2 });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const [d, ...rest] = pick.split('|');
    if (!d) { toast('Pick a record first.', 'red'); return; }
    const ok = await act(() => api('/links', { method: 'POST', body: JSON.stringify({ from: { domain, id: String(id) }, to: { domain: d, id: rest.join('|') }, rel: rel.trim() || undefined, note: note.trim() || undefined }) }), 'Linked');
    if (ok) { setAdding(false); setQ(''); setPick(''); setRel(''); setNote(''); }
  };
  const rows = (links.data?.links ?? []).filter((l) => !(noBacklinks && isBacklink(l)));
  const hidden = links.data?.hidden;
  return (
    <SectionCard title="Linked records" h="auto" action={
      <Group gap={4} wrap="nowrap">
        <Button size="compact-xs" variant="subtle" component="a" href={`#/graph?d=${domain}&i=${encodeURIComponent(String(id))}`}>Graph</Button>
        <Button size="compact-xs" variant="light" onClick={() => setAdding(true)}>Add link</Button>
      </Group>
    }>
      <Stack gap="xs">
        {links.error && <Text size="sm" c="red">{(links.error as Error).message}</Text>}
        {links.data && !rows.length && <Text size="sm" c="dimmed">{hidden ? `Nothing you can see. ${hidden} linked record(s) are hidden.` : 'Not linked to anything yet.'}</Text>}
        {rows.map((l) => (
          <Group key={rowKey(l)} justify="space-between" wrap="nowrap">
            <Group gap="xs" style={{ minWidth: 0 }}>
              <Badge variant="light">{DOMAIN_WORD[l.other.domain] ?? l.other.domain}</Badge>
              <Anchor size="sm" href={recordHref(l.other.domain, l.other.id)}>{l.other.title}</Anchor>
              {[l.rel !== 'related' && l.rel, l.other.date, l.note].filter(Boolean).map((t) => <Text key={String(t)} size="xs" c="dimmed">{t}</Text>)}
            </Group>
            {l.from_field
              ? <Text size="xs" c="dimmed" style={{ flex: 'none' }}>from {l.direction === 'in' ? 'its' : 'the'} {fieldWord(l.from_field)} field</Text>
              : <Button size="compact-xs" variant="subtle" color="gray" onClick={() => act(() => api(`/links/${l.link_id}`, { method: 'DELETE', body: JSON.stringify({ confirm: true }) }), 'Link removed')}>Remove link</Button>}
          </Group>
        ))}
        {!!links.data?.more && <Text size="sm" c="dimmed">and {links.data.more} more</Text>}
      </Stack>
      <Modal opened={adding} onClose={() => setAdding(false)} title="Link to another record">
        <form onSubmit={add}>
          <Stack gap="sm">
            <TextInput label="Find a record" placeholder="Type two or more letters" value={q} onChange={(e) => setQ(e.currentTarget.value)} data-autofocus />
            <Radio.Group value={pick} onChange={setPick} aria-label="Records found">
              <Stack gap={6}>
                {(found.data ?? []).filter((r) => !(r.domain === domain && String(r.id) === String(id))).map((r) => (
                  <Radio key={`${r.domain}|${r.id}`} value={`${r.domain}|${r.id}`} label={`${DOMAIN_WORD[r.domain] ?? r.domain}: ${r.title}${r.date ? ` (${r.date})` : ''}`} />
                ))}
              </Stack>
            </Radio.Group>
            <TextInput label="Relation" placeholder="related (or for, about, during …)" maxLength={30} value={rel} onChange={(e) => setRel(e.currentTarget.value)} />
            <TextInput label="Note" maxLength={200} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Group justify="flex-end"><Button type="submit">Add link</Button></Group>
          </Stack>
        </form>
      </Modal>
    </SectionCard>
  );
}

