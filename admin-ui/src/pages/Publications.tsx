import { Alert, Anchor, Badge, Button, Card, Checkbox, Code, CopyButton, FileButton, Group, Image, Select, Stack, Switch, Text } from '@mantine/core';
import { IconCopy, IconDownload, IconQuote, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { Ask, ConfirmModal, toast, when } from '../components/records';
import { SectionCard } from '../components/ui';
import { ago } from './SettingsBackups';

export interface Publication {
  doi: string | null; pub_authors: string | null; abstract: string | null; pub_venue: string | null;
  publisher: string | null; pages: string | null; pub_date: string | null; citation_count: number | null; citations_at: string | null;
  pub_type: string | null; pub_url: string | null; pub_image: string | null; pub_pdf: string | null; show_on_website: boolean; public_id: number | null;
}
interface SyncResult { papers: { slug: string; filled: string[]; differs: unknown[] }[]; suggestions: { new: boolean }[]; errors: Record<string, string> }
interface Suggestion { id: number; doi: string | null; title: string; venue: string | null; date: string | null; match: { slug: string; title: string } | null }
export interface PublicationsState {
  orcid: string; auto: boolean; every: string; running: boolean; pending: number; next_run_at: string | null;
  last_run: { last_try_at: string | null; last_error: string | null };
  sources: { source: string; last_try_at: string | null; last_ok_at: string | null; last_error: string | null }[];
  suggestions: Suggestion[];
}

export const SOURCE_NAMES: Record<string, string> = { orcid: 'ORCID', crossref: 'CrossRef', openalex: 'OpenAlex', semanticscholar: 'Semantic Scholar' };
const LABELS: Record<string, string> = { title: 'Title', pub_authors: 'Authors', abstract: 'Abstract', pub_venue: 'Official venue', publisher: 'Publisher', pages: 'Pages', pub_date: 'Date', pub_type: 'Type', pub_url: 'Publisher page' };
const TYPES: [string, string][] = [['', 'Not set'], ['conference-paper', 'Conference paper'], ['journal-article', 'Journal article'], ['poster', 'Poster'], ['book-chapter', 'Book chapter'], ['book', 'Book'], ['preprint', 'Preprint'], ['thesis', 'Thesis'], ['report', 'Technical report'], ['dataset', 'Dataset'], ['software', 'Software']];
const FIELDS: Field[] = [
  { name: 'doi', label: 'DOI', help: 'Like 10.1109/abc.2026.00012; a doi.org address works too.' },
  { name: 'pub_date', label: 'Published', help: 'YYYY-MM-DD, YYYY-MM or YYYY' },
  { name: 'pub_authors', label: 'Authors, as printed', wide: true },
  { name: 'pub_venue', label: 'Official venue', wide: true },
  { name: 'publisher', label: 'Publisher' },
  { name: 'pages', label: 'Pages' },
  { name: 'pub_type', label: 'Type', type: 'select', options: TYPES },
  { name: 'pub_url', label: 'Publisher page' },
  { name: 'abstract', label: 'Abstract', type: 'textarea' },
];
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export function syncWords(r: SyncResult) {
  const filled = r.papers.filter((p) => p.filled.length).length;
  const fresh = r.suggestions.filter((s) => s.new).length;
  const failed = Object.keys(r.errors).map((s) => SOURCE_NAMES[s] ?? s);
  return [`${many(r.papers.length, 'paper')} checked`, filled ? `${filled} filled` : '', fresh ? many(fresh, 'new suggestion') : '', failed.length ? `no answer from ${failed.join(', ')}` : ''].filter(Boolean).join(', ');
}

export const usePublications = () => useQuery({ queryKey: ['papers', 'publications'], queryFn: () => api<PublicationsState>('/publications') });

// Runs one call, says how it went and refreshes everything about papers. The sources can take some seconds.
export function usePublicationCall() {
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const call = async (path: string, body: object, words: (r: any) => string) => {
    setBusy(path);
    try {
      const r = await api<any>(path, { method: 'POST', body: JSON.stringify(body) });
      const errors = r.errors ?? r.sync?.errors;
      toast(words(r), errors && Object.keys(errors).length ? 'orange' : 'teal');
    } catch (e) { toast((e as Error).message, 'red'); }
    await client.invalidateQueries({ queryKey: ['papers'] });
    setBusy(null);
  };
  return { busy, call };
}

function SuggestionRow({ s, papers, busy, call }: { s: Suggestion; papers: { slug: string; title: string; doi?: string | null }[] } & ReturnType<typeof usePublicationCall>) {
  const [choice, setChoice] = useState<string | null>(s.match && s.doi ? s.match.slug : '');
  const [show, setShow] = useState(false);
  const base = `/publications/suggestions/${s.id}`;
  return (
    <Card padding="sm" withBorder shadow="none">
      <Stack gap={6}>
        <Text size="sm" fw={600}>{s.title}</Text>
        <Text size="xs" c="dimmed">{[s.venue, s.date].filter(Boolean).join(' · ')}{s.doi && <>{' · '}<Anchor size="xs" href={`https://doi.org/${s.doi}`} target="_blank" rel="noreferrer">{s.doi}</Anchor></>}</Text>
        {s.match && s.doi && <Text size="xs">The hub has a paper with this title.</Text>}
        <Checkbox size="xs" label="Show on website" checked={show} onChange={(e) => setShow(e.currentTarget.checked)} />
        <Group gap="xs" align="flex-end">
          <Select size="xs" style={{ flex: '1 1 240px' }} label="Add it as" allowDeselect={false} searchable={papers.length > 8} value={choice} onChange={setChoice}
            data={[{ value: '', label: 'A new paper' }, ...(s.doi ? papers.filter((p) => !p.doi).map((p) => ({ value: p.slug, label: p.title })) : [])]} />
          <Button size="xs" loading={busy === `${base}/approve`} disabled={!!busy} onClick={() => call(`${base}/approve`, { ...(choice ? { slug: choice } : { create: true }), show }, (r) => (r.created ? 'Paper added' : 'Linked to the paper'))}>Approve</Button>
          <Button size="xs" variant="default" disabled={!!busy} onClick={() => call(`${base}/dismiss`, {}, () => 'Dismissed')}>Dismiss</Button>
        </Group>
      </Stack>
    </Card>
  );
}

// Papers page: total citations, last sync, Sync now and the works on ORCID the hub does not have.
export function PublicationsLine({ papers }: { papers: { slug: string; title: string; doi?: string | null; citation_count?: number | null }[] }) {
  const state = usePublications();
  const acts = usePublicationCall();
  const withDoi = papers.filter((p) => p.doi);
  const total = withDoi.reduce((n, p) => n + (p.citation_count ?? 0), 0);
  const s = state.data;
  const failing = s?.sources.filter((x) => x.last_error) ?? [];
  return (
    <>
      <Card padding="sm">
        <Group gap="sm" justify="space-between">
          <Group gap="sm">
            <IconQuote size={18} />
            <Text size="sm" fw={600}>Publications</Text>
            <Badge variant="light" tt="none">{many(total, 'citation')}</Badge>
            <Text size="sm" c="dimmed">{many(withDoi.length, 'paper')} with a DOI</Text>
            {s ? <Text size="sm" c="dimmed" title={s.last_run.last_try_at ? when(s.last_run.last_try_at) : undefined}>{s.last_run.last_try_at ? `Synced ${ago(s.last_run.last_try_at)}` : 'Never synced'}{s.auto ? '' : ', automatic sync is off'}</Text>
              : state.isError && <Text size="sm" c="red">{state.error.message}</Text>}
            {failing.length > 0 && <Badge component={Link} to="/settings/publications" style={{ cursor: 'pointer' }} variant="light" color="orange" tt="none">No answer from {failing.map((x) => SOURCE_NAMES[x.source]).join(', ')}</Badge>}
          </Group>
          <Group gap="xs">
            <BibButton />
            <Button size="compact-sm" variant="default" leftSection={<IconRefresh size={14} />} loading={acts.busy === '/publications/sync'} disabled={!!acts.busy}
              onClick={() => acts.call('/publications/sync', {}, syncWords)}>Sync now</Button>
          </Group>
        </Group>
      </Card>
      {!!s?.suggestions.length && (
        <SectionCard h="auto" title={`On your ORCID, not in the hub (${s.suggestions.length})`} description="Approve to add it as a paper or link it to one you have. A dismissed one does not come back.">
          <Stack gap="xs">{s.suggestions.map((x) => <SuggestionRow key={x.id} s={x} papers={papers} {...acts} />)}</Stack>
        </SectionCard>
      )}
    </>
  );
}

interface Details { shown_through: { slug: string; title: string }[]; differs: { field: string; value: string; yours: string | null; source: string }[]; citations: { count: number; source: string; at: string }[] }

function Abstract({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Text size="xs" c="dimmed">Abstract</Text>
      <Text size="sm" lineClamp={open ? undefined : 4} style={{ whiteSpace: 'pre-line' }}>{text}</Text>
      {text.length > 320 && <Anchor component="button" type="button" size="xs" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</Anchor>}
    </div>
  );
}

interface Bib { count: number; bibtex: string; missing: { slug: string; fields: string[] }[] }

// BibTeX of one paper, or of all published ones, to copy or download.
export function BibButton({ slug }: { slug?: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['papers', 'bibtex', slug ?? ''], queryFn: () => api<Bib>(`/publications/bibtex${slug ? `?slug=${encodeURIComponent(slug)}` : ''}`), enabled: open });
  const save = () => {
    const url = URL.createObjectURL(new Blob([q.data!.bibtex], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug ?? 'publications'}.bib`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <Button size="compact-sm" variant="default" onClick={() => setOpen(true)}>BibTeX</Button>
      {open && (
        <DetailModal title={slug ? 'BibTeX' : `BibTeX of ${q.data ? many(q.data.count, 'published paper') : 'the published papers'}`} size="min(760px, 94vw)" onClose={() => setOpen(false)}>
          {q.isError ? <Alert color="red">{q.error.message}</Alert> : !q.data ? <Text size="sm" c="dimmed">Loading…</Text> : !q.data.count ? <Text size="sm">No paper is published yet.</Text> : (
            <Stack>
              {q.data.missing.length > 0 && <Alert color="yellow" variant="light">{q.data.missing.map((m) => `${slug ? 'This paper' : m.slug} has no ${m.fields.join(', ')}`).join('; ')}. Add it under Publication, Edit.</Alert>}
              <Code block style={{ maxHeight: '55vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{q.data.bibtex}</Code>
              <Group gap="xs">
                <CopyButton value={q.data.bibtex}>{({ copied, copy }) => <Button size="xs" leftSection={<IconCopy size={14} />} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
                <Button size="xs" variant="default" leftSection={<IconDownload size={14} />} onClick={save}>Download .bib</Button>
              </Group>
            </Stack>
          )}
        </DetailModal>
      )}
    </>
  );
}

interface StoredFile { group: string; name: string; type: string; title: string | null; uses: { title: string }[] }

// Picks a stored portfolio file, or uploads one and picks it.
export function FilePick({ label, kind, value, onPick }: { label: string; kind: 'picture' | 'pdf' | 'any'; value: string | null; onPick: (name: string | null) => Promise<unknown> }) {
  const client = useQueryClient();
  const files = useQuery({ queryKey: ['assets'], queryFn: () => api<{ files: StoredFile[] }>('/assets') });
  const [busy, setBusy] = useState(false);
  const pick = async (what: () => Promise<string | null>) => {
    setBusy(true);
    try { await onPick(await what()); await client.invalidateQueries({ queryKey: ['assets'] }); } catch (e) { toast((e as Error).message, 'red'); }
    setBusy(false);
  };
  const upload = (f: File | null) => {
    if (!f) return;
    // Refused here, before it is stored: the picker's file filter can be switched off by the user.
    const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    const picture = !pdf && f.type.startsWith('image/');
    if (!((pdf && kind !== 'picture') || (picture && kind !== 'pdf'))) return toast(`That is not a ${kind === 'pdf' ? 'PDF' : kind === 'picture' ? 'picture' : 'picture or a PDF'}.`, 'red');
    pick(async () => {
      const r = await api<{ name: string }>('/assets/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      return r.name;
    });
  };
  const fits = (f: StoredFile) => f.group === 'portfolio' && ((kind !== 'picture' && f.type === 'pdf') || (kind !== 'pdf' && (f.type === 'picture' || f.type === 'animation')));
  const data = (files.data?.files ?? []).filter(fits).map((f) => ({ value: f.name, label: `${f.title ?? f.uses[0]?.title ?? 'Not used'} (${f.name.slice(0, 6)})` }));
  return (
    <Group gap="xs" align="flex-end">
      <Select size="xs" style={{ flex: '1 1 200px' }} label={label} placeholder="None" searchable clearable disabled={busy} value={value} data={data} nothingFoundMessage="No such file"
        onChange={(v) => { if (v !== value) pick(async () => v); }} />
      <FileButton onChange={upload} accept={[kind !== 'picture' && '.pdf', kind !== 'pdf' && '.png,.jpg,.jpeg,.webp,.gif'].filter(Boolean).join(',')}>{(props) => <Button {...props} size="xs" variant="default" loading={busy}>Upload</Button>}</FileButton>
    </Group>
  );
}

function Website({ slug, p, through, save }: { slug: string; p: Publication & { status: string; title: string }; through: { slug: string; title: string }[]; save: (body: Record<string, string | null>) => Promise<boolean> }) {
  const client = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const set = async (show: boolean) => {
    setBusy(true);
    try {
      await api(`/papers/${encodeURIComponent(slug)}/website`, { method: 'PUT', body: JSON.stringify({ show }) });
      toast(show ? 'Shown on the website' : 'Taken off the website');
    } catch (e) { toast((e as Error).message, 'red'); }
    await Promise.all([client.invalidateQueries({ queryKey: ['papers'] }), client.invalidateQueries({ queryKey: ['assets'] })]);
    setBusy(false);
  };
  const toggle = (show: boolean) => (show && !['accepted', 'published'].includes(p.status)
    ? setAsk({ title: 'Show this paper on the website?', body: `Its status is "${p.status}". Everyone will see its title, authors and abstract.`, confirm: 'Show it', run: () => set(true) })
    : set(show));
  return (
    <SectionCard h="auto" title="Website" description="Your public portfolio. The brief, notes, status and files of the paper are never shown.">
      <Stack gap="sm">
        <Switch label="Show on website" checked={p.show_on_website} disabled={busy} onChange={(e) => toggle(e.currentTarget.checked)} />
        {through.length > 0 && <Text size="sm">Already there through {through.map((x, i) => <span key={x.slug}>{i ? ', ' : ''}<Anchor component={Link} to={`/projects/${encodeURIComponent(x.slug)}`}>{x.title}</Anchor></span>)}: that card shows its citations, so the paper gets no card of its own.</Text>}
        {p.pub_image && <Image src={`/admin/api/assets/file?group=portfolio&name=${p.pub_image}&thumb=1`} alt="Picture on the card" mah={140} w="auto" maw="100%" fit="contain" radius="sm" style={{ alignSelf: 'flex-start' }} />}
        <FilePick label="Picture" kind="picture" value={p.pub_image} onPick={(v) => save({ pub_image: v })} />
        <FilePick label="PDF" kind="pdf" value={p.pub_pdf} onPick={(v) => save({ pub_pdf: v })} />
        {p.pub_pdf && <Anchor size="sm" href={`/admin/api/assets/file?group=portfolio&name=${p.pub_pdf}`} target="_blank" rel="noreferrer">Open the PDF</Anchor>}
      </Stack>
      <ConfirmModal ask={ask} onClose={() => setAsk(null)} />
    </SectionCard>
  );
}

// The public facts of one paper. Before a paper is accepted this is only an Add button (a DOI or preprint link can come early);
// with any of them filled in, the rest and the website switch show too.
export function PaperPublication({ slug, p, save }: { slug: string; p: Publication & { status: string; title: string }; save: (body: Record<string, string | null>) => Promise<boolean> }) {
  const base = `/papers/${encodeURIComponent(slug)}/publication`;
  const some = !!(p.pub_image || p.pub_pdf || p.show_on_website) || FIELDS.some((f) => p[f.name as keyof Publication]);
  const full = some || ['accepted', 'published'].includes(p.status);
  const details = useQuery({ queryKey: ['papers', 'publication', slug], queryFn: () => api<Details>(base), enabled: full });
  const { busy, call } = usePublicationCall();
  const [editing, setEditing] = useState(false);
  const history = details.data?.citations ?? [];
  const differs = details.data?.differs ?? [];
  const line = [TYPES.find(([k]) => k && k === p.pub_type)?.[1], p.pub_date, p.pages && `pages ${p.pages}`, p.publisher].filter(Boolean).join(' · ');
  return (
    <>
    <SectionCard h="auto" title="Publication" description={p.doi ? 'Empty fields are filled from CrossRef and OpenAlex; what you typed is never changed.' : full ? 'Add the DOI and the sync fills in the rest.' : 'Has a DOI or a preprint already? Add it here.'}
      action={<Group gap="xs" justify="flex-end">
        {some && <BibButton slug={slug} />}
        {p.doi && <Button size="compact-sm" variant="default" loading={busy === `${base}/sync`} disabled={!!busy} onClick={() => call(`${base}/sync`, {}, syncWords)}>Sync</Button>}
        <Button size="compact-sm" variant="default" onClick={() => setEditing(true)}>{some ? 'Edit' : 'Add'}</Button>
      </Group>}>
      <Stack gap="sm">
        {p.doi && <Text size="sm"><Anchor href={`https://doi.org/${p.doi}`} target="_blank" rel="noreferrer" style={{ overflowWrap: 'anywhere' }}>{p.doi}</Anchor></Text>}
        {p.pub_authors && <Text size="sm">{p.pub_authors}</Text>}
        {(p.pub_venue || line) && <div>{p.pub_venue && <Text size="sm" fs="italic">{p.pub_venue}</Text>}{line && <Text size="sm" c="dimmed">{line}</Text>}</div>}
        {p.abstract && <Abstract text={p.abstract} />}
        {p.citation_count != null && (
          <div>
            <Group gap="xs"><Badge variant="light" tt="none">{many(p.citation_count, 'citation')}</Badge>{p.citations_at && <Text size="xs" c="dimmed">checked {ago(p.citations_at)}</Text>}</Group>
            {history.length > 1 && <Text size="xs" c="dimmed" mt={4}>{history.slice(0, 6).map((c) => `${c.count} on ${new Date(c.at).toLocaleDateString()}`).join(', ')}</Text>}
          </div>
        )}
        {details.isError && <Alert color="red">{details.error.message}</Alert>}
        {differs.map((d) => (
          <Alert key={d.field} color="yellow" variant="light" title={`${LABELS[d.field] ?? d.field}: ${SOURCE_NAMES[d.source] ?? d.source} says something else`}>
            <Text size="sm" lineClamp={6} mb="xs" style={{ overflowWrap: 'anywhere' }}>{d.value}</Text>
            <Button size="compact-sm" variant="default" loading={busy === `${base}/use`} disabled={!!busy} onClick={() => call(`${base}/use`, { field: d.field }, () => 'Value taken over')}>Use this</Button>
          </Alert>
        ))}
      </Stack>
      {editing && (
        <DetailModal title="Publication details" size="min(760px, 94vw)" onClose={() => setEditing(false)}>
          <RecordForm fields={FIELDS} initial={valuesOf(FIELDS, p)} submit="Save"
            onSave={async (changed) => { if (!Object.keys(changed).length || await save(changed)) setEditing(false); }} />
        </DetailModal>
      )}
    </SectionCard>
    {full && <Website slug={slug} p={p} through={details.data?.shown_through ?? []} save={save} />}
    </>
  );
}
