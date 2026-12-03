import { Box, Card, Center, Group, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { Icon, IconInbox } from '@tabler/icons-react';
import { ReactNode } from 'react';
import { Link } from 'react-router-dom';


export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <Group justify="space-between" align="flex-end" gap="sm">
      <Box>
        <Title order={2} fz={26}>{title}</Title>
        {description && <Text c="dimmed" size="sm">{description}</Text>}
      </Box>
      {actions}
    </Group>
  );
}

export function StatCard({ label, value, detail, icon: IconType, color = 'brand', to }: {
  label: string; value: ReactNode; detail?: ReactNode; icon: Icon; color?: string; to?: string;
}) {
  const body = (
    <Group justify="space-between" align="flex-start" wrap="nowrap">
      <Box style={{ minWidth: 0 }}>
        <Text size="sm" c="dimmed" fw={500}>{label}</Text>
        <Text fz={28} fw={700} lh={1.3}>{value}</Text>
        {detail && <Text size="xs" c="dimmed">{detail}</Text>}
      </Box>
      <ThemeIcon variant="light" color={color} size={44} radius="md"><IconType size={24} stroke={1.7} /></ThemeIcon>
    </Group>
  );
  return to ? <Card component={Link} to={to}>{body}</Card> : <Card>{body}</Card>;
}

export function SectionCard({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <Card h="100%">
      <Group justify="space-between" align="flex-start" mb="md" wrap="nowrap">
        <Box>
          <Title order={5}>{title}</Title>
          {description && <Text size="xs" c="dimmed">{description}</Text>}
        </Box>
        {action}
      </Group>
      {children}
    </Card>
  );
}

export function EmptyState({ children, icon: IconType = IconInbox, color = 'gray', h = 180 }: { children: ReactNode; icon?: Icon; color?: string; h?: number }) {
  return (
    <Center mih={h}>
      <Stack align="center" gap="xs">
        <ThemeIcon variant="light" color={color} size={44} radius="xl"><IconType size={22} /></ThemeIcon>
        <Text size="sm" c="dimmed" ta="center">{children}</Text>
      </Stack>
    </Center>
  );
}
