// A new link from the Graph page: the first record is fixed; the second comes from a drag or pick, or is searched here.
import { Button, Group, Modal, Radio, Stack, Text, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { DOMAIN_WORD, searchRecords } from '../components/notes';
import { toast, useAct } from '../components/records';

export interface LinkEnd { domain: string; id: string; title: string }

export function GraphLinkModal({ from, to, onClose }: { from: LinkEnd; to?: LinkEnd; onClose: () => void }) {
  const act = useAct('links');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState('');
  const [rel, setRel] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const found = useQuery({ queryKey: ['search', 'link', q.trim()], queryFn: () => searchRecords(q.trim()), enabled: !to && q.trim().length >= 2 });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const [d, ...rest] = pick.split('|');
    const other = to ? { domain: to.domain, id: to.id } : d ? { domain: d, id: rest.join('|') } : null;
    if (!other) { toast('Pick a record first.', 'red'); return; }
    setBusy(true);
    const ok = await act(() => api('/links', { method: 'POST', body: JSON.stringify({ from: { domain: from.domain, id: from.id }, to: other, rel: rel.trim() || undefined, note: note.trim() || undefined }) }), 'Linked');
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal opened onClose={onClose} title="Add link">
      <form onSubmit={add}>
        <Stack gap="sm">
          <Text size="sm">From “{from.title}”{to ? ` to “${to.title}”` : ''}</Text>
          {!to && (
            <>
              <TextInput label="Find a record" placeholder="Type two or more letters" value={q} onChange={(e) => setQ(e.currentTarget.value)} data-autofocus />
              <Radio.Group value={pick} onChange={setPick} aria-label="Records found">
                <Stack gap={6}>
                  {(found.data ?? []).filter((r) => !(r.domain === from.domain && String(r.id) === from.id)).map((r) => (
                    <Radio key={`${r.domain}|${r.id}`} value={`${r.domain}|${r.id}`} label={`${DOMAIN_WORD[r.domain] ?? r.domain}: ${r.title}`} />
                  ))}
                </Stack>
              </Radio.Group>
            </>
          )}
          <TextInput label="Relation" placeholder="related (or for, about, during …)" maxLength={30} value={rel} onChange={(e) => setRel(e.currentTarget.value)} data-autofocus={to ? true : undefined} />
          <TextInput label="Note" maxLength={200} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Group justify="flex-end"><Button type="submit" loading={busy}>Add link</Button></Group>
        </Stack>
      </form>
    </Modal>
  );
}
