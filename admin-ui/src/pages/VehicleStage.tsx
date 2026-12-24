import { ActionIcon, Badge, Box, Button, Checkbox, FileButton, Card, ColorSwatch, CopyButton, Group, RingProgress, SimpleGrid, Stack, Text, Title, Tooltip, UnstyledButton, Center, Loader, Modal, SegmentedControl, TextInput } from '@mantine/core';
import { IconCheck, IconCoin, IconCopy, IconDropletHalf2, IconEye, IconGauge, IconTool } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState, Suspense, lazy } from 'react';
import { api } from '../api';
import { toast } from '../components/records';
import { freshness, MileageUpdate } from './VehicleMileage';

export interface Due { service_id: number; category: string; from_miles?: number | null; from_date?: string | null; next_due_miles: number | null; next_due_date: string | null; miles_left: number | null; days_left: number | null }

const words = (s: string) => s.replace(/_/g, ' ');
export const dueColor = (d: Due) => ((d.miles_left ?? 1) < 0 || (d.days_left ?? 1) < 0 ? 'red' : (d.miles_left ?? 1e9) <= 500 || (d.days_left ?? 1e9) <= 30 ? 'orange' : 'teal');

// How much of the interval is used up, 0-100, by whichever of miles or days is further along.
export function used(d: Due): number {
  const parts: number[] = [];
  if (d.next_due_miles != null && d.miles_left != null && d.from_miles != null && d.next_due_miles > d.from_miles) parts.push(1 - d.miles_left / (d.next_due_miles - d.from_miles));
  if (d.next_due_date && d.days_left != null && d.from_date) {
    const span = (Date.parse(d.next_due_date) - Date.parse(d.from_date)) / 86400000;
    if (span > 0) parts.push(1 - d.days_left / span);
  }
  if (!parts.length) return dueColor(d) === 'red' ? 100 : 0;
  return Math.round(Math.min(1, Math.max(0, ...parts)) * 100);
}

// A plain side view, drawn here, for a car with no photo.
export function Silhouette({ color }: { color?: string }) {
  return (
    <svg viewBox="0 0 320 120" role="img" aria-label="Car" style={{ width: '100%', maxWidth: 420, color: color ?? 'var(--mantine-color-dimmed)' }}>
      <ellipse cx="160" cy="104" rx="138" ry="7" fill="currentColor" opacity="0.12" />
      <path d="M22 84c-3-14 3-25 17-28l42-6 34-24c8-5 17-8 27-8h40c14 0 26 5 37 15l24 20 39 8c14 3 22 11 22 24 0 6-3 9-9 9h-25a26 26 0 0 0-52 0h-119a26 26 0 0 0-52 0H34c-7 0-11-3-12-10Z" fill="currentColor" opacity="0.55" />
      <path d="M96 50l27-19c6-4 12-5 19-5h17v24H96Zm73-24h14c10 0 19 3 27 10l17 14h-58V26Z" fill="var(--mantine-color-body)" opacity="0.85" />
      {[73, 244].map((x) => (
        <g key={x}>
          <circle cx={x} cy="95" r="20" fill="currentColor" />
          <circle cx={x} cy="95" r="9" fill="var(--mantine-color-body)" />
        </g>
      ))}
    </svg>
  );
}

const paint = (color?: string | null) => {
  const c = color?.trim().toLowerCase().replace(/\s+/g, '');
  return c && typeof CSS !== 'undefined' && CSS.supports('color', c) ? c : undefined;
};

export function Stage({ name, subtitle, color, plate, retired, picture, actions }: { name: string; subtitle: string; color?: string | null; plate?: string | null; retired: boolean; picture?: ReactNode; actions: ReactNode }) {
  const swatch = paint(color);
  return (
    <Card radius="lg" padding="lg" style={{ background: 'radial-gradient(ellipse 80% 70% at 50% 75%, light-dark(var(--mantine-color-gray-2), var(--mantine-color-dark-4)), light-dark(var(--mantine-color-white), var(--mantine-color-dark-7)) 75%)' }}>
      <Group justify="space-between" align="flex-start" gap="sm">
        <div>
          <Group gap="sm"><Title order={2}>{name}</Title>{retired && <Badge color="gray">Retired</Badge>}</Group>
          <Group gap="xs" mt={4}>
            {swatch && <ColorSwatch size={12} color={swatch} />}
            <Text size="sm" c="dimmed">{[subtitle, color].filter(Boolean).join(' · ') || 'Add the year, make and model with Edit'}</Text>
            {plate && <Text size="xs" fw={700} ff="monospace" px={8} py={2} style={{ border: '2px solid var(--mantine-color-default-border)', borderRadius: 6, letterSpacing: 2 }}>{plate}</Text>}
          </Group>
        </div>
        <Group gap="xs">{actions}</Group>
      </Group>
      <Box mt="md" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 150 }}>{picture ?? <Silhouette />}</Box>
    </Card>
  );
}

function Gauge({ label, value, unit, note, icon, side, action }: { label: string; value: ReactNode; unit?: string; note?: ReactNode; icon: ReactNode; side?: ReactNode; action?: ReactNode }) {
  return (
    <Card radius="md" padding="md">
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
        <div style={{ minWidth: 0 }}>
          <Group gap={6} wrap="nowrap" c="dimmed">{icon}<Text size="xs" tt="uppercase" fw={600}>{label}</Text></Group>
          <Text fw={700} mt={6} style={{ fontSize: 'clamp(1.25rem, 4.5vw, 1.9rem)', fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>{value}{unit && <Text span size="sm" c="dimmed" fw={500}> {unit}</Text>}</Text>
          {note && <Text size="xs" c="dimmed" mt={4}>{note}</Text>}
          {action && <div style={{ marginTop: 4, marginLeft: -6 }}>{action}</div>}
        </div>
        {side}
      </Group>
    </Card>
  );
}

interface Figures { mpg: number | null; mpg_segments: { mpg: number }[]; cost_per_mile: number | null; spend: { fuel: number; service: number; total: number }; upcoming: Due[]; last_reading?: { date: string; actor: string } | null }

const whole = (n: number) => `$${Math.round(n).toLocaleString()}`;

export function Gauges({ vehicleId, odometer, s, dueText }: { vehicleId: number; odometer: number | null; s: Figures; dueText: (d: Due) => string }) {
  const fresh = freshness(s.last_reading);
  // The last stretch against the average of the ones before it.
  const prior = s.mpg_segments.slice(-6, -1);
  const last = s.mpg_segments[s.mpg_segments.length - 1];
  const delta = prior.length && last ? Math.round((last.mpg - prior.reduce((n, x) => n + x.mpg, 0) / prior.length) * 10) / 10 : null;
  const next = [...s.upcoming].sort((a, b) => used(b) - used(a))[0];
  return (
    <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
      <Gauge label="Odometer" icon={<IconGauge size={14} />} value={odometer?.toLocaleString() ?? '-'} unit={odometer != null ? 'mi' : undefined}
        note={<span style={fresh.stale ? { color: 'var(--mantine-color-orange-6)' } : undefined}>{fresh.text}{s.last_reading ? `, by ${s.last_reading.actor === 'admin' ? 'you' : s.last_reading.actor}` : ''}</span>}
        action={<MileageUpdate vehicleId={vehicleId} odometer={odometer} stale={fresh.stale} />} />
      <Gauge label="Economy" icon={<IconDropletHalf2 size={14} />} value={s.mpg ?? '-'} unit={s.mpg != null ? 'mpg' : undefined}
        note={s.mpg == null ? 'Needs two full fill-ups' : delta == null ? 'Full fill to full fill' : <Badge size="sm" variant="light" color={delta >= 0 ? 'teal' : 'orange'} tt="none">{delta >= 0 ? '+' : ''}{delta} last fill</Badge>} />
      <Gauge label="Cost per mile" icon={<IconCoin size={14} />} value={s.cost_per_mile == null ? '-' : `$${s.cost_per_mile.toFixed(2)}`}
        note={`${whole(s.spend.total)}: fuel ${whole(s.spend.fuel)}, service ${whole(s.spend.service)}`} />
      <Gauge label="Next service" icon={<IconTool size={14} />} value={next ? words(next.category).replace(/^./, (c) => c.toUpperCase()) : '-'} note={next ? dueText(next) : 'Set "due again" when you log service'}
        side={next && <RingProgress size={64} thickness={7} roundCaps sections={[{ value: used(next), color: dueColor(next) }]} label={<Text ta="center" size="xs" fw={700}>{used(next)}%</Text>} />} />
    </SimpleGrid>
  );
}

// Shop values in two columns, each copied with a click; the VIN stays hidden until asked for.
export function ShopSpecs({ specs, notes, vin, hasVin, onReveal }: { specs: Record<string, string>; notes?: string | null; vin?: string | null; hasVin?: boolean; onReveal: () => void }) {
  const rows = Object.entries(specs);
  const cell = (k: string, value: string) => (
    <CopyButton key={k} value={value}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}>
          <UnstyledButton onClick={copy} p={8} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 8, minWidth: 0 }}>
            <Group justify="space-between" wrap="nowrap" gap={4}><Text size="xs" c="dimmed" tt="capitalize" truncate>{words(k)}</Text>{copied ? <IconCheck size={12} /> : <IconCopy size={12} opacity={0.4} />}</Group>
            <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>{value}</Text>
          </UnstyledButton>
        </Tooltip>
      )}
    </CopyButton>
  );
  return (
    <Stack gap="xs">
      {!rows.length && !notes && !hasVin && <Text size="sm" c="dimmed">Add oil, tire and filter details with Edit.</Text>}
      {!!rows.length && <SimpleGrid cols={2} spacing={6}>{rows.map(([k, x]) => cell(k, x))}</SimpleGrid>}
      {hasVin && (vin ? cell('VIN', vin) : (
        <Group justify="space-between" wrap="nowrap"><Text size="sm" c="dimmed">VIN</Text><Group gap={4} wrap="nowrap"><Text size="sm" ff="monospace">•••••••••</Text><ActionIcon variant="subtle" color="gray" aria-label="Show VIN" onClick={onReveal}><IconEye size={14} /></ActionIcon></Group></Group>
      ))}
      {notes && <Text size="sm">{notes}</Text>}
    </Stack>
  );
}

export const modelUrl = (id: number, model: string) => `/admin/api/vehicles/${id}/model?v=${model}`;
const ModelView = lazy(() => import('../components/ModelView'));
export const photoUrl = (id: number, photo: string) => `/admin/api/vehicles/${id}/photo?v=${photo}`;

// The car as a 3D model or a photo (3D first when there is one), or the drawing, with the buttons to add, replace or remove.
export function CarPicture({ id, name, photo, model, credit }: { id: number; name: string; photo?: string | null; model?: string | null; credit?: string | null }) {
  const client = useQueryClient();
  const [cut, setCut] = useState(true);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<'3d' | 'photo' | null>(null);
  const [pending, setPending] = useState<File | null>(null);
  const [line, setLine] = useState('');
  const [ask, setAsk] = useState(false);
  const view = model ? chosen ?? '3d' : 'photo';
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await client.invalidateQueries({ queryKey: ['vehicles'] });
    } catch (e) {
      toast((e as Error).message, 'red');
    } finally {
      setBusy(false);
    }
  };
  const upload = (file: File | null) => {
    if (!file) return;
    void run(async () => {
      const out = await api<{ background_removed: boolean }>(`/vehicles/${id}/photo${cut ? '?remove_background=1' : ''}`, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
      toast(cut && !out.background_removed ? 'Saved with its background: the background service did not answer' : 'Photo saved', cut && !out.background_removed ? 'yellow' : 'green');
      setChosen('photo');
    });
  };
  const saveModel = () => {
    const file = pending;
    if (!file) return;
    setPending(null);
    void run(async () => {
      await api(`/vehicles/${id}/model?credit=${encodeURIComponent(line)}`, { method: 'PUT', headers: { 'Content-Type': 'model/gltf-binary' }, body: file });
      toast('3D model saved', 'green');
      setChosen('3d');
    });
  };
  const remove = (what: 'photo' | 'model') => run(() => api(`/vehicles/${id}/${what}`, { method: 'DELETE' }));
  return (
    <Stack align="center" gap="xs" w="100%">
      {model && <SegmentedControl size="xs" aria-label="Show the car as" value={view} onChange={(v) => setChosen(v as '3d' | 'photo')} data={[{ value: '3d', label: '3D' }, { value: 'photo', label: 'Photo' }]} />}
      {view === '3d' && model ? (
        <Suspense fallback={<Center h={340}><Loader size="sm" /></Center>}><ModelView src={modelUrl(id, model)} label={`3D model of ${name}. Drag to rotate.`} /></Suspense>
      ) : photo ? <img src={photoUrl(id, photo)} alt={name} style={{ maxWidth: '100%', maxHeight: 280, objectFit: 'contain' }} /> : <Silhouette />}
      {view === '3d' && credit && <Text size="xs" c="dimmed" ta="center">Model: {credit}</Text>}
      <Group gap="sm" justify="center">
        {view === 'photo' && <>
          <FileButton onChange={upload} accept="image/png,image/jpeg,image/webp">{(props) => <Button {...props} size="compact-sm" variant="subtle" color="gray" loading={busy}>{photo ? 'Change photo' : 'Add photo'}</Button>}</FileButton>
          <Checkbox size="xs" label="Remove background" checked={cut} onChange={(e) => setCut(e.currentTarget.checked)} />
          {photo && <Button size="compact-sm" variant="subtle" color="red" disabled={busy} onClick={() => remove('photo')}>Remove photo</Button>}
        </>}
        <FileButton onChange={(f) => { if (f) { setLine(credit ?? ''); setPending(f); } }} accept=".glb,model/gltf-binary">{(props) => <Button {...props} size="compact-sm" variant="subtle" color="gray" loading={busy}>{model ? 'Change 3D model' : 'Add 3D model'}</Button>}</FileButton>
        {view === '3d' && model && <Button size="compact-sm" variant="subtle" color="red" disabled={busy} onClick={() => setAsk(true)}>Remove 3D model</Button>}
      </Group>
      <Modal opened={!!pending} onClose={() => setPending(null)} title="Add 3D model">
        <Stack>
          <Text size="sm">{pending?.name} ({pending ? (pending.size / 1048576).toFixed(1) : 0} MB, 25 MB at most)</Text>
          <TextInput label="Credit" description="Who made it and its licence, if it asks to be credited. Shown under the 3D view." maxLength={300} value={line} onChange={(e) => setLine(e.currentTarget.value)} />
          <Group justify="flex-end"><Button variant="default" onClick={() => setPending(null)}>Cancel</Button><Button onClick={saveModel}>Upload</Button></Group>
        </Stack>
      </Modal>
      <Modal opened={ask} onClose={() => setAsk(false)} title="Remove the 3D model?">
        <Group justify="flex-end"><Button variant="default" onClick={() => setAsk(false)}>Cancel</Button><Button color="red" onClick={() => { setAsk(false); void remove('model'); }}>Remove</Button></Group>
      </Modal>
    </Stack>
  );
}
