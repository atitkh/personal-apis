import { Box, Card, Center, Group, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { Icon, IconInbox } from '@tabler/icons-react';
import { ReactNode } from 'react';
import { Link } from 'react-router-dom';


export function PageHeader({ title, description, actions, badges }: { title: string; description?: ReactNode; actions?: ReactNode; badges?: ReactNode }) {
  return (
    <Group justify="space-between" align="flex-end" gap="sm">
      <Box style={{ minWidth: 0 }}>
        <Group gap="sm">
          <Title order={2} fz={26} style={{ overflowWrap: 'anywhere' }}>{title}</Title>
          {badges}
        </Group>
        {description && <Text c="dimmed" size="sm">{description}</Text>}
      </Box>
      {actions}
    </Group>
  );
}

export function StatCard({ label, value, detail, icon: IconType, color = 'brand', to, onClick, active }: {
  label: string; value: ReactNode; detail?: ReactNode; icon: Icon; color?: string; to?: string;
  // A card that toggles a filter: pass onClick, and active for the picked one.
  onClick?: () => void; active?: boolean;
}) {
  const body = (
    <Group justify="space-between" align="flex-start" wrap="nowrap">
      <Box style={{ minWidth: 0 }}>
        <Text size="sm" c="dimmed" fw={500} className="stat-label">{label}</Text>
        <Text fz={28} fw={700} lh={1.3} className="stat-value">{value}</Text>
        {detail && <Text size="xs" c="dimmed" className="stat-detail">{detail}</Text>}
      </Box>
      <ThemeIcon variant="light" color={color} size={44} radius="md" className="stat-icon"><IconType size={24} stroke={1.7} /></ThemeIcon>
    </Group>
  );
  if (onClick) {
    return (
      <Card component="button" type="button" onClick={onClick} aria-pressed={!!active} padding="md" ta="left" className="stat-button stat-card">
        {body}
      </Card>
    );
  }
  return to ? <Card component={Link} to={to} className="stat-card">{body}</Card> : <Card className="stat-card">{body}</Card>;
}

export function SectionCard({ title, description, action, children, h = '100%' }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; h?: string }) {
  return (
    <Card h={h}>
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

export function EmptyState({ children, icon: IconType = IconInbox, color = 'gray', h = 180, action }: { children: ReactNode; icon?: Icon; color?: string; h?: number; action?: ReactNode }) {
  return (
    <Center mih={h}>
      <Stack align="center" gap="xs">
        <ThemeIcon variant="light" color={color} size={44} radius="xl"><IconType size={22} /></ThemeIcon>
        <Text size="sm" c="dimmed" ta="center">{children}</Text>
        {action}
      </Stack>
    </Center>
  );
}

// The save/test button row at the foot of a settings card.
export function Actions({ children }: { children: ReactNode }) {
  return <Group justify="flex-end" gap="sm" pt="sm" style={{ borderTop: '1px solid var(--app-border)' }}>{children}</Group>;
}
