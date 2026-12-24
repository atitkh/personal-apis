import { Alert, Anchor, Badge, Button, Card, Group, Select, Stack, Text } from '@mantine/core';
import { IconQuote, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { DetailModal } from '../components/DetailModal';
import { Field, RecordForm, valuesOf } from '../components/fields';
import { toast, when } from '../components/records';
import { SectionCard } from '../components/ui';
import { ago } from './SettingsBackups';

export interface Publication {
  doi: string | null; pub_authors: string | null; abstract: string | null; pub_venue: string | null;
  publisher: string | null; pages: string | null; pub_date: string | null; citation_count: number | null; citations_at: string | null;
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
const LABELS: Record<string, string> = { title: 'Title', pub_authors: 'Authors', abstract: 'Abstract', pub_venue: 'Official venue', publisher: 'Publisher', pages: 'Pages', pub_date: 'Date' };
const FIELDS: Field[] = [
  { name: 'doi', label: 'DOI', help: 'Like 10.1109/abc.2026.00012; a doi.org address works too.' },
  { name: 'pub_date', label: 'Published', help: 'YYYY-MM-DD, YYYY-MM or YYYY' },
  { name: 'pub_authors', label: 'Authors, as printed', wide: true },
  { name: 'pub_venue', label: 'Official venue', wide: true },
  { name: 'publisher', label: 'Publisher' },
  { name: 'pages', label: 'Pages' },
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
  const base = `/publications/suggestions/${s.id}`;
  return (
    <Card padding="sm" withBorder shadow="none">
      <Stack gap={6}>
        <Text size="sm" fw={600}>{s.title}</Text>
        <Text size="xs" c="dimmed">{[s.venue, s.date].filter(Boolean).join(' · ')}{s.doi && <>{' · '}<Anchor size="xs" href={`https://doi.org/${s.doi}`} target="_blank" rel="noreferrer">{s.doi}</Anchor></>}</Text>
        {s.match && s.doi && <Text size="xs">The hub has a paper with this title.</Text>}
        <Group gap="xs" align="flex-end">
          <Select size="xs" style={{ flex: '1 1 240px' }} label="Add it as" allowDeselect={false} searchable={papers.length > 8} value={choice} onChange={setChoice}
            data={[{ value: '', label: 'A new paper' }, ...(s.doi ? papers.filter((p) => !p.doi).map((p) => ({ value: p.slug, label: p.title })) : [])]} />
          <Button size="xs" loading={busy === `${base}/approve`} disabled={!!busy} onClick={() => call(`${base}/approve`, choice ? { slug: choice } : { create: true }, (r) => (r.created ? 'Paper added' : 'Linked to the paper'))}>Approve</Button>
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
          <Button size="compact-sm" variant="default" leftSection={<IconRefresh size={14} />} loading={acts.busy === '/publications/sync'} disabled={!!acts.busy}
            onClick={() => acts.call('/publications/sync', {}, syncWords)}>Sync now</Button>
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

interface Details { differs: { field: string; value: string; yours: string | null; source: string }[]; citations: { count: number; source: string; at: string }[] }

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

// The public facts of one paper. Shown once a paper is accepted or published, or as soon as it has any of them.
export function PaperPublication({ slug, p, save }: { slug: string; p: Publication & { status: string }; save: (body: Record<string, string | null>) => Promise<boolean> }) {
  const base = `/papers/${encodeURIComponent(slug)}/publication`;
  const some = FIELDS.some((f) => p[f.name as keyof Publication]);
  const show = some || ['accepted', 'published'].includes(p.status);
  const details = useQuery({ queryKey: ['papers', 'publication', slug], queryFn: () => api<Details>(base), enabled: show });
  const { busy, call } = usePublicationCall();
  const [editing, setEditing] = useState(false);
  if (!show) return null;
  const history = details.data?.citations ?? [];
  const differs = details.data?.differs ?? [];
  const line = [p.pub_date, p.pages && `pages ${p.pages}`, p.publisher].filter(Boolean).join(' · ');
  return (
    <SectionCard h="auto" title="Publication" description={p.doi ? 'Empty fields are filled from CrossRef and OpenAlex; what you typed is never changed.' : 'Add the DOI and the sync fills in the rest.'}
      action={<Group gap="xs" wrap="nowrap">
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
  );
}
