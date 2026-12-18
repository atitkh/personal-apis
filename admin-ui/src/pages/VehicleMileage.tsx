import { Button, Group, NumberInput, Popover, Stack, Text } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { toast } from '../components/records';

const STALE_DAYS = 14;
const today = () => new Date().toLocaleDateString('sv-SE');
export const daysSince = (date: string) => Math.max(0, Math.round((Date.parse(today()) - Date.parse(date)) / 86400000));

// How fresh the odometer is, in words; `stale` is true once a reading is two weeks old or missing.
export function freshness(last: { date: string } | null | undefined): { stale: boolean; text: string } {
  if (!last) return { stale: true, text: 'No reading yet' };
  const n = daysSince(last.date);
  return { stale: n > STALE_DAYS, text: n === 0 ? 'Updated today' : `Last reading ${n} ${n === 1 ? 'day' : 'days'} ago` };
}

// One number to type; it is saved as today's mileage reading. The server warns when the number does not fit the entries around it.
export function MileageUpdate({ vehicleId, odometer, stale }: { vehicleId: number; odometer: number | null; stale: boolean }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [miles, setMiles] = useState<number | string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (miles === '' || Number(miles) < 0) return setError('Type the odometer reading.');
    setBusy(true);
    setError('');
    try {
      const out = await api<{ warnings?: string[] }>(`/vehicles/${vehicleId}/odometer`, { method: 'POST', body: JSON.stringify({ miles: Number(miles), date: today() }) });
      await client.invalidateQueries({ queryKey: ['vehicles'] });
      toast(out.warnings?.length ? out.warnings.join(' ') : 'Mileage updated', out.warnings?.length ? 'yellow' : 'green');
      setOpen(false);
      setMiles('');
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover opened={open} onChange={setOpen} position="bottom-start" withArrow trapFocus shadow="md">
      <Popover.Target>
        <Button size="compact-xs" variant={stale ? 'light' : 'subtle'} color={stale ? 'orange' : 'gray'} leftSection={<IconRefresh size={12} />} onClick={() => setOpen((o) => !o)}>Update</Button>
      </Popover.Target>
      <Popover.Dropdown>
        <form onSubmit={save} noValidate>
          <Stack gap="xs" w={220}>
            <NumberInput label="Odometer now" suffix=" mi" thousandSeparator="," allowNegative={false} allowDecimal={false} data-autofocus value={miles} onChange={setMiles}
              placeholder={odometer != null ? String(odometer.toLocaleString()) : undefined} error={error || undefined} inputMode="numeric" />
            <Group justify="flex-end" gap="xs"><Button size="compact-sm" variant="default" onClick={() => setOpen(false)}>Cancel</Button><Button size="compact-sm" type="submit" loading={busy}>Save</Button></Group>
            <Text size="xs" c="dimmed">Saved as today's reading.</Text>
          </Stack>
        </form>
      </Popover.Dropdown>
    </Popover>
  );
}
