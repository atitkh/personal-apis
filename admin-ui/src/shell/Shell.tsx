import {
  ActionIcon, Anchor, AppShell, Avatar, Box, Breadcrumbs, Burger, Group, Kbd, Menu, NavLink, ScrollArea, Skeleton, Stack, Text,
  ThemeIcon, Tooltip, UnstyledButton, useComputedColorScheme, useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useLocalStorage } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { spotlight } from '@mantine/spotlight';
import {
  IconPlus,
  IconHexagonLetterH, IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand, IconLogout, IconMoon, IconSearch,
  IconSettings, IconSun,
} from '@tabler/icons-react';
import { ReactNode, Suspense, useEffect } from 'react';
import { Link, NavLink as RouterLink, useLocation } from 'react-router-dom';
import { CountBadge, DotBadge, useBadges } from './badges';
import { api } from '../api';
import { NAV, NAV_GROUPS } from './nav';
import { Search } from './Search';
import { QuickAdd } from './QuickAdd';
import { openQuickAdd } from './quickAddEvent';
import { Shortcuts } from './shortcuts';
import { DomainNotice } from './DomainNotice';
import { TabBar } from './TabBar';

function Crumbs() {
  const { pathname } = useLocation();
  const [first, ...rest] = pathname.split('/').filter(Boolean);
  const page = NAV.find((n) => n.to === `/${first}`);
  const tail = rest.map((s) => decodeURIComponent(s)).join(' / ');
  return (
    <Breadcrumbs visibleFrom="xs" separatorMargin="xs" style={{ minWidth: 0, flexWrap: 'nowrap' }}>
      <Text size="sm" c="dimmed">Admin</Text>
      {tail && page ? <Anchor component={Link} to={page.to} size="sm" c="dimmed">{page.label}</Anchor> : <Text size="sm" fw={600}>{page?.label ?? (first ? first[0].toUpperCase() + first.slice(1) : 'Overview')}</Text>}
      {tail ? <Text size="sm" fw={600} truncate maw={260}>{tail}</Text> : null}
    </Breadcrumbs>
  );
}

function AccountMenu() {
  const signOut = async () => {
    try {
      await api('/logout', { method: 'POST' });
      window.location.reload();
    } catch (e) {
      notifications.show({ color: 'red', title: 'Could not sign out', message: (e as Error).message });
    }
  };
  return (
    <Menu position="bottom-end" width={200} shadow="md">
      <Menu.Target>
        <UnstyledButton aria-label="Account menu">
          <Avatar color="brand" variant="filled" radius="xl" size={32}>A</Avatar>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Admin</Menu.Label>
        <Menu.Item component={Link} to="/settings" leftSection={<IconSettings size={16} />}>Settings</Menu.Item>
        <Menu.Divider />
        <Menu.Item color="red" onClick={signOut} leftSection={<IconLogout size={16} />}>Sign out</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [opened, { toggle, close }] = useDisclosure();
  const [mini, setMini] = useLocalStorage({ key: 'admin-sidebar-mini', defaultValue: false, getInitialValueInEffect: false });
  const { setColorScheme } = useMantineColorScheme();
  const scheme = useComputedColorScheme('dark');
  const { pathname } = useLocation();
  useEffect(() => { close(); }, [pathname, close]);
  // The mobile drawer always shows labels.
  const badges = useBadges();
  const compact = mini && !opened;

  return (
    <AppShell
      layout="alt"
      header={{ height: 60 }}
      navbar={{ width: { base: 260, sm: mini ? 72 : 244 }, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding={{ base: 'md', md: 'xl' }}
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group wrap="nowrap" style={{ minWidth: 0 }}>
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label="Open navigation" />
            <Tooltip label={mini ? 'Expand sidebar' : 'Collapse sidebar'}>
              <ActionIcon visibleFrom="sm" variant="subtle" color="gray" size="lg" aria-label="Toggle sidebar" onClick={() => setMini(!mini)}>
                {mini ? <IconLayoutSidebarLeftExpand size={20} /> : <IconLayoutSidebarLeftCollapse size={20} />}
              </ActionIcon>
            </Tooltip>
            <Crumbs />
          </Group>
          <Group gap="sm" wrap="nowrap">
            <UnstyledButton onClick={spotlight.open} visibleFrom="sm" px="sm" py={6} w={240} style={{ border: '1px solid var(--app-border)', borderRadius: 'var(--mantine-radius-md)' }}>
              <Group justify="space-between" wrap="nowrap">
                <Group gap={8} wrap="nowrap" c="dimmed"><IconSearch size={16} /><Text size="sm">Search…</Text></Group>
                <Kbd size="xs">Ctrl K</Kbd>
              </Group>
            </UnstyledButton>
            <ActionIcon hiddenFrom="sm" variant="default" size="lg" aria-label="Search" onClick={spotlight.open}><IconSearch size={18} /></ActionIcon>
            <Tooltip label="Quick add (Q)">
              <ActionIcon size="lg" aria-label="Quick add" onClick={openQuickAdd}><IconPlus size={18} /></ActionIcon>
            </Tooltip>
            <ActionIcon variant="default" size="lg" aria-label="Toggle color scheme" onClick={() => setColorScheme(scheme === 'dark' ? 'light' : 'dark')}>
              {scheme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
            </ActionIcon>
            <AccountMenu />
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar>
        <Group h={60} px="md" gap="sm" wrap="nowrap" justify={compact ? 'center' : 'space-between'} style={{ borderBottom: '1px solid var(--app-border)' }}>
          <Group gap="sm" wrap="nowrap">
            <ThemeIcon size={36} radius="md" variant="gradient" gradient={{ from: 'brand.6', to: 'grape.5', deg: 135 }}>
              <IconHexagonLetterH size={22} />
            </ThemeIcon>
            {!compact && (
              <Box>
                <Text fw={700} lh={1.2}>Personal Hub</Text>
                <Text size="xs" c="dimmed" lh={1.2}>Admin</Text>
              </Box>
            )}
          </Group>
          <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label="Close navigation" />
        </Group>
        <AppShell.Section grow component={ScrollArea} p="sm">
          <Stack gap="lg">
            {NAV_GROUPS.map((g) => (
              <Box key={g.label}>
                {!compact && <Text size="xs" fw={600} tt="uppercase" c="dimmed" px="sm" mb={6} style={{ letterSpacing: '0.06em' }}>{g.label}</Text>}
                {g.items.map((n) => (
                  <Tooltip key={n.to} label={n.label} position="right" disabled={!compact}>
                    <NavLink
                      className="nav-link"
                      component={RouterLink}
                      to={n.to}
                      active={pathname.startsWith(n.to)}
                      aria-label={n.label}
                      label={compact ? undefined : n.label}
                      leftSection={compact ? <DotBadge badge={badges[n.to]}><n.icon size={19} stroke={1.7} /></DotBadge> : <n.icon size={19} stroke={1.7} />}
                      rightSection={compact ? undefined : <CountBadge badge={badges[n.to]} />}
                      styles={compact ? { root: { justifyContent: 'center' }, section: { margin: 0 }, body: { display: 'none' } } : undefined}
                    />
                  </Tooltip>
                ))}
              </Box>
            ))}
          </Stack>
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main>
        <Box maw={1500} mx="auto">
          <DomainNotice />
          <Suspense fallback={<Stack aria-busy="true" aria-label="Loading"><Skeleton h={48} w={260} /><Skeleton h={96} /><Skeleton h={320} /></Stack>}>{children}</Suspense>
          <DomainNotice footer />
        </Box>
      </AppShell.Main>
      <TabBar onMore={toggle} />
      <Search />
      <QuickAdd />
      <Shortcuts toggleMenu={() => (window.matchMedia('(min-width: 48em)').matches ? setMini(!mini) : toggle())} />
    </AppShell>
  );
}
