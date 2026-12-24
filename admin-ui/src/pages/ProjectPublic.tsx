import { Button, Card, Group, MultiSelect, SimpleGrid, Stack, TagsInput, Text, TextInput, Textarea, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { FilePick } from './Publications';
import { guard, useDirtyGuard } from '../components/dirty';

interface Fields {
  title: string; date_text: string | null; doi: string | null; image: string | null; video: string | null;
  tech: string[] | null; categories: string[] | null; links: string[] | null; published: number;
}
interface Draft { title: string; date_text: string; doi: string; image: string; video: string; tech: string[]; categories: string[]; links: string }

const toDraft = (p: Fields): Draft => ({
  title: p.title, date_text: p.date_text ?? '', doi: p.doi ?? '', image: p.image ?? '', video: p.video ?? '',
  tech: p.tech ?? [], categories: p.categories ?? [], links: (p.links ?? []).join('\n'),
});
// Stored files are named by content; records hold their full public address.
export const MEDIA = 'https://api.atitkharel.com.np/portfolio/atit/media/';
const stored = (address: string) => (address.startsWith(MEDIA) ? address.slice(MEDIA.length) : null);
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

// What only a field change should send: lists stay lists, an emptied text becomes null.
function changes(before: Draft, after: Draft) {
  const out: Record<string, unknown> = {};
  (Object.keys(after) as (keyof Draft)[]).forEach((k) => {
    if (JSON.stringify(before[k]) === JSON.stringify(after[k])) return;
    const v = after[k];
    if (k === 'links') out.links = lines(v as string);
    else if (typeof v === 'string' && k !== 'title') out[k] = v.trim() || null;
    else out[k] = v;
  });
  return out;
}

// The public portfolio fields (summary and the page text have their own editors).
export function PublicFields({ p, save, noun = 'project' }: { p: Fields; save: (body: Record<string, unknown>) => Promise<boolean>; noun?: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const cats = useQuery({ queryKey: ['projects', 'categories'], queryFn: () => api<{ categories: { name: string }[] }>('/projects/categories'), enabled: draft !== null });
  const before = toDraft(p);
  const dirty = draft !== null && Object.keys(changes(before, draft)).length > 0;
  useDirtyGuard(dirty);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => d && { ...d, [k]: v });
  const commit = async () => {
    if (!draft) return;
    setSaving(true);
    if (await save(changes(before, draft))) setDraft(null);
    setSaving(false);
  };
  const names = [...new Set([...(cats.data?.categories ?? []).map((c) => c.name), ...(draft?.categories ?? [])])];
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Title order={5}>Public details</Title>
        {draft === null && <Button size="compact-sm" variant="subtle" onClick={() => setDraft(before)}>Edit</Button>}
      </Group>
      {draft === null ? (
        <Stack gap={4}>
          {([['Title', before.title], ['Tech', before.tech.join(', ')], ['Categories', before.categories.join(', ')], ['Date', before.date_text],
            ['Links', lines(before.links).join(', ')], ['Image', before.image], ['Video', before.video], ['DOI', before.doi]] as const).map(([label, value]) => (
            <Text key={label} size="sm" style={{ overflowWrap: 'anywhere' }}><Text span c="dimmed">{label}: </Text>{value || '—'}</Text>
          ))}
        </Stack>
      ) : (
        <Stack gap="xs">
          {!!p.published && <Text size="xs" c="dimmed">This {noun} is on the website: saving changes it there.</Text>}
          <TextInput label="Title" maxLength={120} value={draft.title} onChange={(e) => set('title', e.currentTarget.value)} />
          <TagsInput label="Tech" value={draft.tech} onChange={(v) => set('tech', v)} splitChars={[',']} acceptValueOnBlur />
          <MultiSelect label="Categories" data={names} value={draft.categories} onChange={(v) => set('categories', v)} />
          <Textarea label="Links" description="One address per line" autosize minRows={2} value={draft.links} onChange={(e) => set('links', e.currentTarget.value)} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Date as shown" maxLength={40} value={draft.date_text} onChange={(e) => set('date_text', e.currentTarget.value)} />
            <TextInput label="DOI" maxLength={120} value={draft.doi} onChange={(e) => set('doi', e.currentTarget.value)} />
            <TextInput label="Image" maxLength={500} value={draft.image} onChange={(e) => set('image', e.currentTarget.value)} />
            <TextInput label="Video" maxLength={500} value={draft.video} onChange={(e) => set('video', e.currentTarget.value)} />
          </SimpleGrid>
          <FilePick label="Choose the image from Assets" kind="picture" value={stored(draft.image)} onPick={async (name) => set('image', name ? MEDIA + name : '')} />
          <FilePick label="Add a PDF to the links" kind="pdf" value={null} onPick={async (name) => { if (name) set('links', [...lines(draft.links), MEDIA + name].join('\n')); }} />
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={() => guard(() => setDraft(null), 'Leave without saving?')}>Cancel</Button>
            <Button size="xs" loading={saving} disabled={!dirty || !draft.title.trim()} onClick={commit}>Save</Button>
          </Group>
        </Stack>
      )}
    </Card>
  );
}
