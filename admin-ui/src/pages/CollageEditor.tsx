import { Alert, Button, Group, Loader, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowBackUp, IconArrowDown, IconArrowUp, IconCopy, IconFlipHorizontal, IconTrash, IconWand } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PointerEvent as RPointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useDirtyGuard } from '../components/dirty';
import { errorText } from './wardrobeShared';

// The outfit collage: every item with a photo is a picture on a canvas that can be dragged, resized (corner handle), rotated
// (top handle) and layered. Places are fractions of the canvas, the same numbers the server draws the saved picture from.
// A second shoe is a "copy" of the first (optionally mirrored). Item names are plain text.

interface Copy { x: number; y: number; w: number; angle: number; z: number; flip: boolean }
interface LayoutItem { id: number; name: string; photo: string; aspect: number; x: number; y: number; w: number; angle: number; z: number; auto: boolean; copies: Copy[] }
interface Layout { canvas_ratio: number; items: LayoutItem[] }
interface Place { key: string; id: number; copy: number | null; name: string; photo: string; aspect: number; x: number; y: number; w: number; angle: number; z: number; flip: boolean }

const BACKGROUND = '#ffffff';
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function toPlaces(layout: Layout): Place[] {
  const out: Place[] = [];
  for (const i of layout.items) {
    out.push({ key: `${i.id}:base`, id: i.id, copy: null, name: i.name, photo: i.photo, aspect: i.aspect, x: i.x, y: i.y, w: i.w, angle: i.angle, z: i.z, flip: false });
    i.copies.forEach((c, n) => out.push({ key: `${i.id}:${n}`, id: i.id, copy: n, name: i.name, photo: i.photo, aspect: i.aspect, ...c }));
  }
  return out;
}

function toBody(places: Place[], ratio: number) {
  const ids = [...new Set(places.map((p) => p.id))];
  return {
    canvas_ratio: ratio,
    layout: ids.map((id) => {
      const base = places.find((p) => p.id === id && p.copy === null)!;
      const copies = places.filter((p) => p.id === id && p.copy !== null).map((c) => ({ x: c.x, y: c.y, w: c.w, angle: c.angle, z: c.z, flip: c.flip }));
      return { item_id: id, x: base.x, y: base.y, w: base.w, angle: base.angle, z: base.z, copies };
    }),
  };
}

type Drag = { kind: 'move' | 'size' | 'turn'; key: string; px: number; py: number; x: number; y: number; w: number };

export function CollageEditor({ outfitId, savedAt }: { outfitId: number; savedAt: string }) {
  const qc = useQueryClient();
  const layout = useQuery({ queryKey: ['wardrobe', 'layout', outfitId, savedAt], queryFn: () => api<Layout>(`/wardrobe/outfits/${outfitId}/layout`) });
  if (layout.isError) return <Alert color="red">{errorText(layout.error)}</Alert>;
  if (!layout.data) return <Loader size="sm" />;
  return <Canvas key={`${outfitId}:${savedAt}`} outfitId={outfitId} layout={layout.data} onSaved={() => qc.invalidateQueries({ queryKey: ['wardrobe'] })} />;
}

function Canvas({ outfitId, layout, onSaved }: { outfitId: number; layout: Layout; onSaved: () => void }) {
  const initial = useMemo(() => toPlaces(layout), [layout]);
  const [places, setPlaces] = useState<Place[]>(initial);
  const [selected, setSelected] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const ratio = layout.canvas_ratio;
  const dirty = JSON.stringify(places) !== JSON.stringify(initial);
  useDirtyGuard(dirty);
  useEffect(() => { setPlaces(initial); }, [initial]);

  const patch = (key: string, fields: Partial<Place>) => setPlaces((ps) => ps.map((p) => (p.key === key ? { ...p, ...fields } : p)));
  const current = places.find((p) => p.key === selected) ?? null;

  const save = useMutation({
    mutationFn: () => api(`/wardrobe/outfits/${outfitId}/layout`, { method: 'PUT', body: JSON.stringify(toBody(places, ratio)) }),
    onSuccess: () => { notifications.show({ color: 'green', message: 'Layout saved' }); onSaved(); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not save the layout', message: errorText(e) }),
  });
  const auto = useMutation({
    mutationFn: () => api<Layout>(`/wardrobe/outfits/${outfitId}/layout?auto=1`),
    onSuccess: (l) => { setPlaces(toPlaces(l)); setSelected(null); },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not arrange', message: errorText(e) }),
  });

  const start = (e: RPointerEvent, p: Place, kind: Drag['kind']) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelected(p.key);
    drag.current = { kind, key: p.key, px: e.clientX, py: e.clientY, x: p.x, y: p.y, w: p.w };
  };
  const move = (e: RPointerEvent) => {
    const d = drag.current;
    const rect = box.current?.getBoundingClientRect();
    if (!d || !rect) return;
    if (d.kind === 'move') {
      patch(d.key, { x: clamp(d.x + (e.clientX - d.px) / rect.width, -0.5, 1.2), y: clamp(d.y + (e.clientY - d.py) / rect.height, -0.5, 1.2) });
    } else if (d.kind === 'size') {
      patch(d.key, { w: clamp(d.w + (e.clientX - d.px) / rect.width, 0.05, 1.5) });
    } else {
      const p = places.find((q) => q.key === d.key);
      if (!p) return;
      const cx = rect.left + (p.x + p.w / 2) * rect.width;
      const cy = rect.top + (p.y + (p.w / p.aspect) * ratio / 2) * rect.height;
      let a = Math.atan2(e.clientY - cy, e.clientX - cx) + Math.PI / 2;
      if (a > Math.PI) a -= 2 * Math.PI;
      patch(d.key, { angle: Math.abs(a) < 0.06 ? 0 : a });
    }
  };
  const end = () => { drag.current = null; };

  const layer = (dir: 1 | -1) => {
    if (!current) return;
    const zs = places.map((p) => p.z);
    patch(current.key, { z: dir > 0 ? Math.max(...zs) + 1 : Math.min(...zs) - 1 });
  };
  const addCopy = () => {
    if (!current) return;
    const n = places.filter((p) => p.id === current.id && p.copy !== null).length;
    if (n >= 5) return;
    const copy: Place = { ...current, key: `${current.id}:new${Date.now()}`, copy: n, x: clamp(current.x + 0.08, -0.5, 1.2), y: current.y, flip: true };
    setPlaces((ps) => [...ps, copy]);
    setSelected(copy.key);
  };
  const removeCopy = () => {
    if (!current || current.copy === null) return;
    const id = current.id;
    // Number the remaining copies of this item again so that they stay 0, 1, 2…
    setPlaces((ps) => { let n = 0; return ps.filter((p) => p.key !== current.key).map((p) => (p.id === id && p.copy !== null ? { ...p, copy: n++ } : p)); });
    setSelected(null);
  };

  if (places.length === 0) return <Text size="sm" c="dimmed">None of this outfit's items has a photo yet, so there is nothing to arrange.</Text>;
  const sorted = [...places].sort((a, b) => a.z - b.z);

  return (
    <Stack gap="xs">
      <div
        ref={box}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerDown={() => setSelected(null)}
        style={{ position: 'relative', width: '100%', aspectRatio: String(ratio), background: BACKGROUND, borderRadius: 8, overflow: 'hidden', touchAction: 'none', userSelect: 'none', border: '1px solid var(--mantine-color-default-border)' }}
      >
        {sorted.map((p, order) => {
          const sel = p.key === selected;
          return (
            <div
              key={p.key}
              onPointerDown={(e) => start(e, p, 'move')}
              style={{ position: 'absolute', left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, zIndex: order + 1, cursor: 'grab', transform: `rotate(${p.angle}rad)`, transformOrigin: 'center', outline: sel ? '2px solid var(--mantine-color-blue-5)' : 'none' }}
            >
              <img src={`/admin/api/wardrobe/photo/${encodeURIComponent(p.photo)}`} alt={p.name} draggable={false} style={{ display: 'block', width: '100%', pointerEvents: 'none', transform: p.flip ? 'scaleX(-1)' : undefined }} />
              {sel && (
                <>
                  <div onPointerDown={(e) => start(e, p, 'size')} style={{ position: 'absolute', right: -9, bottom: -9, width: 20, height: 20, borderRadius: 10, background: 'var(--mantine-color-blue-6)', border: '2px solid white', cursor: 'nwse-resize' }} />
                  <div onPointerDown={(e) => start(e, p, 'turn')} style={{ position: 'absolute', left: 'calc(50% - 10px)', top: -28, width: 20, height: 20, borderRadius: 10, background: 'var(--mantine-color-teal-6)', border: '2px solid white', cursor: 'crosshair' }} />
                </>
              )}
            </div>
          );
        })}
      </div>
      <Text size="xs" c="dimmed">
        {current ? `${current.name}${current.copy !== null ? ' (copy)' : ''}: drag to move, blue dot to resize, green dot to turn.` : 'Tap an item, then drag it. Tap empty space to deselect.'}
      </Text>
      <Group gap="xs">
        <Button size="xs" variant="default" leftSection={<IconArrowUp size={14} />} disabled={!current} onClick={() => layer(1)}>Forward</Button>
        <Button size="xs" variant="default" leftSection={<IconArrowDown size={14} />} disabled={!current} onClick={() => layer(-1)}>Back</Button>
        <Button size="xs" variant="default" leftSection={<IconCopy size={14} />} disabled={!current} onClick={addCopy}>Add copy</Button>
        <Button size="xs" variant="default" leftSection={<IconFlipHorizontal size={14} />} disabled={!current || current.copy === null} onClick={() => current && patch(current.key, { flip: !current.flip })}>Mirror</Button>
        <Button size="xs" variant="default" color="red" leftSection={<IconTrash size={14} />} disabled={!current || current.copy === null} onClick={removeCopy}>Remove copy</Button>
      </Group>
      <Group gap="xs">
        <Button size="xs" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>Save layout</Button>
        <Button size="xs" variant="default" leftSection={<IconWand size={14} />} loading={auto.isPending} onClick={() => auto.mutate()}>Auto-arrange</Button>
        <Button size="xs" variant="subtle" leftSection={<IconArrowBackUp size={14} />} disabled={!dirty} onClick={() => { setPlaces(initial); setSelected(null); }}>Undo changes</Button>
      </Group>
    </Stack>
  );
}
