import { Box, Group, Kbd, Modal, Stack, Text } from '@mantine/core';
import { spotlight } from '@mantine/spotlight';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { openQuickAdd } from './quickAddEvent';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = mac ? '⌘' : 'Ctrl';

// `g` then a letter: [letter, route, page name]. Same map as the old admin.
export const GO: [string, string, string][] = [
  ['o', '/overview', 'Overview'], ['c', '/activity', 'Activity'], ['d', '/digests', 'Digests'], ['p', '/places', 'Places'],
  ['f', '/flights', 'Flights'], ['t', '/trips', 'Trips'], ['j', '/projects', 'Projects'], ['m', '/machines', 'Machines'],
  ['b', '/papers', 'Papers'], ['l', '/lifelog', 'Lifelog'], ['r', '/deadlines', 'Deadlines'], ['e', '/preferences', 'Preferences'],
  ['n', '/entities', 'Entities'], ['w', '/notes', 'Notes'], ['v', '/graph', 'Graph'], ['k', '/keys', 'API keys'],
  ['a', '/agents', 'Agent access'], ['s', '/settings', 'Settings'], ['h', '/wardrobe', 'Wardrobe'], ['u', '/vehicles', 'Vehicles'],
];

// [keys, how they combine, what it does]
export const SHORTCUTS: [string[], '+' | 'then' | '/', string][] = [
  [[MOD, 'K'], '+', 'Search, jump to any page or record, and run actions'],
  ...GO.map(([k, , title]) => [['G', k.toUpperCase()], 'then', `Go to ${title}`] as [string[], 'then', string]),
  [['/'], '+', 'Open the search palette'],
  [['Q'], '+', 'Quick add a note, deadline, task or preference'],
  [['?'], '+', 'Show the keyboard shortcuts'],
  [['['], '+', 'Show or hide the side menu'],
  [['Esc'], '+', 'Close a drawer, dialog or the palette'],
];

const JOIN = { '+': ' + ', then: ' then ', '/': ' / ' };

export function ShortcutList() {
  return (
    <Stack gap={6}>
      {SHORTCUTS.map(([keys, join, text]) => (
        <Group key={text} justify="space-between" wrap="nowrap" gap="md">
          <Text size="sm">{text}</Text>
          <Group gap={4} wrap="nowrap">
            {keys.map((k, i) => <Fragment key={k}>{i > 0 && <Text size="xs" c="dimmed">{JOIN[join]}</Text>}<Kbd>{k}</Kbd></Fragment>)}
          </Group>
        </Group>
      ))}
    </Stack>
  );
}

const typing = (el: Element | null) => !!el && ((el as HTMLElement).isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

// Global key handler plus the ? dialog. Letter keys are ignored while typing or while a dialog/drawer is open.
export function Shortcuts({ toggleMenu }: { toggleMenu: () => void }) {
  const navigate = useNavigate();
  const [help, setHelp] = useState(false);
  const gAt = useRef(0);
  const toggle = useRef(toggleMenu);
  toggle.current = toggleMenu;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (typing(e.target as Element) || typing(document.activeElement)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      const key = e.key;
      if (gAt.current && Date.now() - gAt.current < 1500) {
        gAt.current = 0;
        const hit = GO.find(([k]) => k === key.toLowerCase());
        if (hit) { e.preventDefault(); navigate(hit[1]); }
        return;
      }
      gAt.current = 0;
      if (key === 'g' && !e.shiftKey) gAt.current = Date.now();
      else if (key === '/') {
        e.preventDefault();
        const field = document.querySelector<HTMLInputElement>('main input[type="search"], main input[placeholder^="Search"]');
        if (field) { field.focus(); field.select(); } else spotlight.open();
      } else if (key === 'q') { e.preventDefault(); openQuickAdd(); }
      else if (key === '?') { e.preventDefault(); setHelp(true); }
      else if (key === '[') { e.preventDefault(); toggle.current(); }
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [navigate]);
  return (
    <Modal opened={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" size="lg">
      <Box><Text size="sm" c="dimmed" mb="sm">Letter keys work anywhere except while you type in a field.</Text><ShortcutList /></Box>
    </Modal>
  );
}
