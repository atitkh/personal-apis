import { Alert, Button, Group, Modal, SegmentedControl, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconPower } from '@tabler/icons-react';
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';
import { writeAsk } from '../components/channels';
import { ConfirmModal, type Ask } from '../components/records';

interface Domain { name: string; title: string; enabled: boolean; mcpMode: string; hasTool?: boolean; confirmOff?: string }

// Route segment -> domain name (the pages that show a domain's records).
const DOMAIN_OF = ['digests', 'places', 'flights', 'trips', 'projects', 'machines', 'papers', 'lifelog', 'health', 'deadlines', 'preferences', 'entities', 'notes', 'portfolio', 'vehicles', 'wardrobe'];

// Above a domain's page: a notice when the domain is switched off (Turn on, agent access), else a quiet Switch off.
// Rendered twice: above the page (the switched-off notice only) and, with `footer`, below it (the quiet Switch off).
export function DomainNotice({ footer = false }: { footer?: boolean }) {
  const first = useLocation().pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  const name = DOMAIN_OF.includes(first) ? first : '';
  const qc = useQueryClient();
  const [ask, setAsk] = useState(false);
  const [grant, setGrant] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ['domains'], queryFn: () => api<{ domains: Domain[] }>('/domains'), enabled: !!name });
  const d = q.data?.domains.find((x) => x.name === name);
  const done = () => qc.invalidateQueries({ queryKey: ['domains'] });
  const fail = (e: Error) => notifications.show({ color: 'red', title: 'Could not change the domain', message: e.message });
  const enable = useMutation({ mutationFn: (enabled: boolean) => api(`/domains/${name}`, { method: 'PUT', body: JSON.stringify({ enabled }) }), onSuccess: done, onError: fail });
  const mode = useMutation({ mutationFn: (m: string) => api(`/domains/${name}/mcp`, { method: 'PUT', body: JSON.stringify({ mode: m }) }), onSuccess: done, onError: fail });
  if (!d || (footer ? !d.enabled : d.enabled)) return null;
  if (!d.enabled) {
    return (
      <>
      <Alert color="yellow" mb="md" title={`${d.title} is switched off`}>
        <Text size="sm" mb="xs">Agents, search, the briefing and the graph skip it, and API keys get a "switched off" answer. Your records are untouched, and you can still open and edit them here.</Text>
        <Group gap="md">
          <Button size="xs" loading={enable.isPending} onClick={() => enable.mutate(true)}>Turn on</Button>
          <Group gap={6}>
            <Text size="xs" c="dimmed">Agent access</Text>
            <SegmentedControl size="xs" value={d.mcpMode} data={[{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read' }, { value: 'write', label: 'Read and write' }]} onChange={(m) => (m === 'write' && d.mcpMode !== 'write' ? setGrant(writeAsk(d, () => mode.mutate(m))) : mode.mutate(m))} />
          </Group>
        </Group>
      </Alert>
      <ConfirmModal ask={grant} onClose={() => setGrant(null)} />
      </>
    );
  }
  return (
    <Group justify="flex-end" mt="xl">
      <Button size="compact-xs" variant="subtle" color="gray" leftSection={<IconPower size={14} />} loading={enable.isPending} onClick={() => setAsk(true)}>Switch off {d.title}</Button>
      <Modal opened={ask} onClose={() => setAsk(false)} title={`Switch off ${d.title}?`}>
        <Text size="sm" mb="md">{d.confirmOff || 'Agents and search stop using it; records stay.'}</Text>
        <Group justify="flex-end"><Button variant="default" onClick={() => setAsk(false)}>Cancel</Button><Button color="red" onClick={() => { setAsk(false); enable.mutate(false); }}>Switch off</Button></Group>
      </Modal>
    </Group>
  );
}
