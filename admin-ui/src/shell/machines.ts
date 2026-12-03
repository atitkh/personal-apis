import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// Shared by the Machines pages and Cmd+K, kept apart so the pages stay a lazy chunk.
export interface Machine {
  id: number; entity_id: number; slug: string; name: string; kind: string; aliases: string[];
  role?: string | null; os?: string | null; cpu?: string | null; ram?: string | null; gpu?: string | null; storage?: string | null;
  site?: string | null; owner?: string | null; online: boolean | null; last_seen?: string | null; host_count: number;
}
export interface MachineList {
  machines: Machine[];
  totals: { machines: number; devices: number; networks: number; tracked: number; online: number; by_site: Record<string, number> };
}
// The slug while no other machine has it, else the id.
export const machinePath = (m: Machine, all: Machine[]) => `/machines/${encodeURIComponent(all.filter((x) => x.slug === m.slug).length > 1 ? String(m.id) : m.slug)}`;
export const useMachines = (enabled = true) => useQuery({ queryKey: ['machines', 'list'], queryFn: () => api<MachineList>('/machines?limit=200'), enabled });
