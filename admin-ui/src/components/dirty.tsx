import { Button, Group, Modal, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';

// Unsaved-changes guard. Forms call useDirtyGuard(isDirty); closing a drawer goes through guard(),
// and clicks on in-app links are intercepted by <DirtyHost/> (HashRouter has no blocker).
const dirty = new Set<symbol>();
let show: ((p: { message: string; go: () => void }) => void) | null = null;

export const isDirtyNow = () => dirty.size > 0;

export function useDirtyGuard(isDirty: boolean) {
  const token = useRef(Symbol('dirty'));
  useEffect(() => {
    const t = token.current;
    if (isDirty) dirty.add(t); else dirty.delete(t);
    return () => { dirty.delete(t); };
  }, [isDirty]);
}

// Run `go` now, or after the user agrees to discard.
export function guard(go: () => void, message = 'Discard your changes?') {
  if (dirty.size === 0 || !show) { go(); return; }
  show({ message, go });
}

export function DirtyHost() {
  const [ask, setAsk] = useState<{ message: string; go: () => void } | null>(null);
  useEffect(() => {
    show = setAsk;
    const unload = (e: BeforeUnloadEvent) => { if (dirty.size) { e.preventDefault(); e.returnValue = ''; } };
    const click = (e: MouseEvent) => {
      if (!dirty.size || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank') return;
      const href = a.getAttribute('href') ?? '';
      if (!href.startsWith('#') || href === window.location.hash) return;
      e.preventDefault();
      e.stopPropagation();
      setAsk({ message: 'Leave without saving?', go: () => { dirty.clear(); window.location.hash = href; } });
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => { show = null; window.removeEventListener('beforeunload', unload); document.removeEventListener('click', click, true); };
  }, []);
  const close = () => setAsk(null);
  return (
    <Modal opened={!!ask} onClose={close} title={ask?.message} zIndex={500} size="sm">
      <Text size="sm">Your edits have not been saved and will be lost.</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={close}>Keep editing</Button>
        <Button color="red" onClick={() => { const g = ask?.go; close(); g?.(); }}>Discard</Button>
      </Group>
    </Modal>
  );
}
