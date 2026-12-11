import { Badge, Indicator } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';

export interface NavBadge { count: number; urgent: boolean }

// Which navigation entry shows a domain's count.
const ROUTE: Record<string, string> = { agent_tasks: '/agent-tasks' };
const routeOf = (domain: string) => ROUTE[domain] ?? `/${domain}`;

// "Needs attention" per navigation entry; asked again every half minute and on each page change.
export function useBadges(): Record<string, NavBadge> {
  const client = useQueryClient();
  const { pathname } = useLocation();
  const q = useQuery({ queryKey: ['badges'], queryFn: () => api<{ badges: Record<string, NavBadge> }>('/badges'), refetchInterval: 30_000, refetchOnWindowFocus: true });
  useEffect(() => { client.invalidateQueries({ queryKey: ['badges'] }); }, [pathname, client]);
  return Object.fromEntries(Object.entries(q.data?.badges ?? {}).map(([domain, b]) => [routeOf(domain), b]));
}

const shown = (n: number) => (n > 99 ? '99+' : String(n));

export function CountBadge({ badge }: { badge?: NavBadge }) {
  if (!badge?.count) return null;
  return <Badge size="sm" circle={badge.count < 10} variant="filled" color={badge.urgent ? 'red' : 'yellow'} aria-label={`${badge.count} need attention`}>{shown(badge.count)}</Badge>;
}

// A dot on an icon, for places too narrow for a number (collapsed navigation, phone tab bar).
export function DotBadge({ badge, children }: { badge?: NavBadge; children: ReactNode }) {
  return <Indicator disabled={!badge?.count} color={badge?.urgent ? 'red' : 'yellow'} size={8} offset={2}>{children}</Indicator>;
}
