import { Button, Group, Modal, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

// Unsaved-changes guard. Forms call useDirtyGuard(isDirty); closing a drawer goes through guard(),
// and <DirtyHost/> (inside the router, which has no blocker with HashRouter) intercepts clicks on
// in-app links and browser back/forward.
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
  // The entry on screen, to go back to when a back/forward is refused.
  const here = useRef({ url: window.location.href, state: window.history.state });
  const location = useLocation();
  useEffect(() => { here.current = { url: window.location.href, state: window.history.state }; }, [location]);
  useEffect(() => {
    show = setAsk;
    // Capture on window runs before the router's own popstate listener, so a stopped event never reaches it.
    let restoring = false;
    const pop = (e: PopStateEvent) => {
      if (restoring) { restoring = false; e.stopImmediatePropagation(); return; }
      const { url, state } = here.current;
      if (!dirty.size || window.location.href === url) return;
      e.stopImmediatePropagation();
      const target = window.location.hash;
      const from = state?.idx;
      const to = e.state?.idx;
      // With both positions known, step back to where we were; otherwise (typed address) push it again.
      const delta = typeof from === 'number' && typeof to === 'number' ? from - to : 0;
      if (delta) { restoring = true; window.history.go(delta); } else window.history.pushState(state, '', url);
      setAsk({ message: 'Leave without saving?', go: () => { dirty.clear(); if (delta) window.history.go(-delta); else window.location.hash = target; } });
    };
    window.addEventListener('popstate', pop, true);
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
    return () => { show = null; window.removeEventListener('popstate', pop, true); window.removeEventListener('beforeunload', unload); document.removeEventListener('click', click, true); };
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
