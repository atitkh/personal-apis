import { Button, Checkbox, Code, Group, Stack } from '@mantine/core';
import { Dispatch, SetStateAction } from 'react';

export interface Choice { scope: string; label: string; checked: boolean }

// One group of scope boxes (read or write) with Select all / Select none; the other groups are left as they are.
// Goes inside a Checkbox.Group.
export function ScopeGroup({ list, setPicked }: { list: Choice[]; setPicked: Dispatch<SetStateAction<string[]>> }) {
  const set = (on: boolean) => setPicked((now) => {
    const group = list.map((c) => c.scope);
    return [...now.filter((x) => !group.includes(x)), ...(on ? group : [])];
  });
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Button size="compact-xs" variant="subtle" onClick={() => set(true)}>Select all</Button>
        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => set(false)}>Select none</Button>
      </Group>
      {list.map((c) => <Checkbox key={c.scope} value={c.scope} label={<>{c.label} <Code>{c.scope}</Code></>} />)}
    </Stack>
  );
}
