import { Text, Title } from '@mantine/core';

export function Placeholder({ name }: { name: string }) {
  return (
    <>
      <Title order={3}>{name}</Title>
      <Text c="dimmed">Not built yet; use the current admin at /admin.</Text>
    </>
  );
}
