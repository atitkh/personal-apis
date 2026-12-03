import { Alert, Button, Modal, MultiSelect, Select, Stack, TextInput } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconPlus } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { STATUSES } from './Projects';

interface NewProject {
  title: string;
  status: string;
  slug?: string;
  categories?: string[];
  next_step?: string;
}

function QuickAddForm({ categories }: { categories: string[] }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState('idea');
  const [picked, setPicked] = useState<string[]>([]);
  const [next, setNext] = useState('');
  const [slug, setSlug] = useState('');

  const create = useMutation({
    mutationFn: (body: NewProject) => api<{ slug: string }>('/projects', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (res) => {
      client.invalidateQueries({ queryKey: ['projects'] });
      notifications.show({ color: 'green', message: 'Project added' });
      navigate(`/projects/${encodeURIComponent(res.slug)}`);
    },
    onError: (e: Error) => notifications.show({ color: 'red', title: 'Could not add the project', message: e.message }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    create.mutate({
      title: title.trim(),
      status,
      ...(slug.trim() ? { slug: slug.trim() } : {}),
      ...(picked.length ? { categories: picked } : {}),
      ...(next.trim() ? { next_step: next.trim() } : {}),
    });
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <TextInput label="Title" required maxLength={120} data-autofocus value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Select label="Status" allowDeselect={false} value={status} onChange={(v) => setStatus(v ?? 'idea')} data={STATUSES.map(([value, label]) => ({ value, label }))} />
        {categories.length > 0 && <MultiSelect label="Categories (optional)" data={categories} value={picked} onChange={setPicked} />}
        <TextInput label="Next step" maxLength={500} placeholder="The one thing to do next" value={next} onChange={(e) => setNext(e.currentTarget.value)} />
        <TextInput label="Slug" maxLength={40} placeholder="made from the title" value={slug} onChange={(e) => setSlug(e.currentTarget.value)} />
        {create.isError && <Alert color="red">{create.error.message}</Alert>}
        <Button type="submit" loading={create.isPending} disabled={!title.trim()}>Add project</Button>
      </Stack>
    </form>
  );
}

export function QuickAdd({ categories }: { categories: string[] }) {
  const [opened, { open, close }] = useDisclosure(false);
  return (
    <>
      <Button leftSection={<IconPlus size={16} />} onClick={open}>New project</Button>
      <Modal opened={opened} onClose={close} title="New project">
        <QuickAddForm categories={categories} />
      </Modal>
    </>
  );
}
