import { Button, Group, Modal, Select, Stack, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { PAPER_STATUSES } from './Papers';
import { pullSentence, type Pulled } from './PaperOverleaf';
import { EntityPicker, SuggestInput } from '../components/pickers';

// Same rule as slugify in services/papers.js.
const slugify = (title: string) => title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');

export function NewPaper({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [slugDraft, setSlug] = useState<string | null>(null);
  const [status, setStatus] = useState('idea');
  const [venue, setVenue] = useState('');
  const [authors, setAuthors] = useState<string[]>([]);
  const [deadline, setDeadline] = useState('');
  const [link, setLink] = useState('');
  const [mode, setMode] = useState('approve');
  const [busy, setBusy] = useState(false);
  const slug = slugDraft ?? slugify(title);

  const create = async () => {
    setBusy(true);
    let made: { slug: string; folder?: { state: string; error?: string; reason?: string } };
    try {
      // A slug the user did not edit is left to the server, which picks a free one.
      made = await api('/papers', { method: 'POST', body: JSON.stringify({ title: title.trim(), slug: slugDraft?.trim() || undefined, status, venue: venue.trim() || null, deadline: deadline || null, ...(authors.length ? { co_authors: authors } : {}) }) });
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not create the paper', message: (e as Error).message });
      setBusy(false);
      return;
    }
    notifications.show({ color: 'green', title: 'Paper created', message: made.slug });
    if (made.folder && made.folder.state !== 'ok') {
      notifications.show({ color: 'yellow', title: 'Paper folder not made', message: made.folder.error || made.folder.reason || made.folder.state });
    }
    if (link.trim()) {
      const base = `/papers/${made.slug}/overleaf`;
      let step = 'Could not link Overleaf';
      try {
        await api(base, { method: 'PUT', body: JSON.stringify({ project_id: link.trim(), push_mode: mode }) });
        notifications.show({ color: 'green', message: 'Overleaf link saved' });
        step = 'Could not pull';
        const r = await api<Pulled>(`${base}/pull`, { method: 'POST', body: '{}' });
        const ok = r.state === 'pulled' || r.state === 'up to date';
        notifications.show({ color: ok && r.merge !== 'conflicts' ? 'green' : 'yellow', title: `Pull: ${r.state}`, message: pullSentence(r) });
      } catch (e) {
        notifications.show({ color: 'red', title: step, message: `${(e as Error).message} The paper was kept.` });
      }
    }
    await qc.invalidateQueries({ queryKey: ['papers'] });
    onClose();
    navigate(`/papers/${made.slug}`);
  };

  return (
    <Modal opened onClose={() => !busy && onClose()} title="New paper">
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Stack>
          <TextInput label="Title" required data-autofocus maxLength={160} value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
          <TextInput label="Slug" maxLength={40} value={slug} onChange={(e) => setSlug(e.currentTarget.value || null)} description="Used in the folder name; it never changes." />
          <Select label="Status" allowDeselect={false} value={status} onChange={(v) => v && setStatus(v)} data={PAPER_STATUSES.map(([value, label]) => ({ value, label }))} />
          <SuggestInput field="paper_venues" label="Venue" value={venue} onChange={setVenue} />
          <EntityPicker multi kinds={['person']} label="Co-authors" maxValues={30} value={authors} onChange={setAuthors} />
          <TextInput label="Deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.currentTarget.value)} />
          <TextInput label="Overleaf project URL or id" description="Optional; links and pulls the project." value={link} onChange={(e) => setLink(e.currentTarget.value)} />
          {link.trim() && <Select label="Push mode" allowDeselect={false} value={mode} onChange={(v) => v && setMode(v)}
            data={[{ value: 'approve', label: 'Ask for approval' }, { value: 'auto', label: 'Automatic' }]} />}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!title.trim()}>Create</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
