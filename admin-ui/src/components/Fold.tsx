import { Button } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react';
import { ReactNode, useState } from 'react';

/** Hides a long run of filter chips behind one button: on phones, or everywhere with `always`. */
export function Fold({ label, always, children }: { label: string; always?: boolean; children: ReactNode }) {
  const phone = useMediaQuery('(max-width: 48em)', undefined, { getInitialValueInEffect: false });
  const [open, setOpen] = useState(false);
  if (!always && !phone) return <>{children}</>;
  return (
    <div>
      <Button variant="subtle" color="gray" size="compact-sm" aria-expanded={open} onClick={() => setOpen(!open)} rightSection={open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}>{label}</Button>
      {open && <div style={{ marginTop: 6 }}>{children}</div>}
    </div>
  );
}
