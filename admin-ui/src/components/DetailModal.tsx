import { Modal } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { ReactNode } from 'react';
import { guard } from './dirty';

// A floating window for a record's details: centred and wide on a computer, a full-screen sheet on a phone. Closing asks
// first when there are unsaved changes (the same guard the side panels used).
export function DetailModal({ title, onClose, children, size = 'min(1100px, 94vw)', closeOnEscape = true }: { title: ReactNode; onClose: () => void; children: ReactNode; size?: string; closeOnEscape?: boolean }) {
  const phone = useMediaQuery('(max-width: 48em)');
  return (
    <Modal
      opened
      onClose={() => guard(onClose)}
      title={title}
      size={size}
      closeOnEscape={closeOnEscape}
      fullScreen={!!phone}
      centered={!phone}
      radius="lg"
      padding="lg"
      overlayProps={{ backgroundOpacity: 0.55, blur: 4 }}
      transitionProps={{ transition: 'pop', duration: 150 }}
      styles={{ title: { fontWeight: 600, fontSize: 'var(--mantine-font-size-lg)' }, header: { paddingBottom: 4 } }}
    >
      {children}
    </Modal>
  );
}
