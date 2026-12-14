import { Box } from '@mantine/core';
import { IconShirt } from '@tabler/icons-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../api';

// Types, the photo element and data hooks shared by the wardrobe pages. Names, notes and tags are shown as plain text.
export interface Count { name: string; count: number }
export interface Facets { categories: Count[]; colours: Count[]; occasions: Count[]; tags: Count[]; missing?: Record<string, number> }
export interface WardrobeItem {
  id: number; name: string; category: string | null;
  colours: string[]; occasions: string[]; fabrics: string[]; tags: string[];
  size: string | null; brand: string | null; price: number | null;
  status: 'active' | 'retired'; worn_count: number; last_worn_on: string | null;
  photo: string | null; has_photo: boolean; current_rev?: number; updated_at?: string;
}
export interface WearEntry { id: number; worn_on: string; item_id: number | null; outfit_id: number | null; note: string | null }
export interface ItemDetail extends WardrobeItem { notes: string | null; wear_log: WearEntry[]; outfits?: { id: number; name: string | null }[] }
export interface OutfitItem { id: number; name: string; category: string | null; status: string }
export interface Outfit {
  id: number; name: string | null; notes: string | null; worn_count: number; last_worn_on: string | null;
  canvas_ratio: number | null; items: OutfitItem[]; updated_at?: string; same_items_as?: { id: number; name: string | null }[];
}

export const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const PHOTO_MAX = 15 * 1024 * 1024;
// Photos are transparent cut-outs, so they sit on a light checker.
export const CHECKER = '#ffffff';

export const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong.');
export const outfitName = (o: { id: number; name: string | null }) => (o.name && o.name.trim() ? o.name : `Outfit ${o.id}`);
export const names = (list?: Count[]) => (list ?? []).filter((c) => c.name).map((c) => c.name);
export const options = (list?: Count[]) => (list ?? []).filter((c) => c.name).map((c) => ({ value: c.name, label: c.name }));

export function Photo({ name, alt, h }: { name: string | null; alt: string; h: number }) {
  return (
    <Box h={h} style={{ background: CHECKER, borderRadius: 'var(--mantine-radius-sm)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {name
        ? <img src={`/admin/api/wardrobe/photo/${encodeURIComponent(name)}`} alt={alt} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        : <IconShirt size={Math.round(h / 3)} stroke={1.4} color="var(--mantine-color-gray-5)" />}
    </Box>
  );
}

export const useFacets = () => useQuery({ queryKey: ['wardrobe', 'facets'], queryFn: () => api<Facets>('/wardrobe/facets') });
export const OUTFIT_PAGE = 24;
export const useOutfits = (q = '') => useInfiniteQuery({
  queryKey: ['wardrobe', 'outfits', q],
  initialPageParam: 0,
  queryFn: ({ pageParam }) => api<{ outfits: Outfit[]; total: number }>(`/wardrobe/outfits?limit=${OUTFIT_PAGE}&offset=${pageParam}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  getNextPageParam: (last, pages) => {
    const seen = pages.reduce((n, p) => n + p.outfits.length, 0);
    return seen < last.total ? seen : undefined;
  },
});
// Every item, retired ones too, for outfit photos and the member pickers.
export const useAllItems = () => useQuery({ queryKey: ['wardrobe', 'all-items'], queryFn: () => api<{ items: WardrobeItem[] }>('/wardrobe/items?status=all&limit=500') });

export { DetailModal } from '../components/DetailModal';
