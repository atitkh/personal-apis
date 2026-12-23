import { diffWordsWithSpace, type Change } from 'diff';
import { CSSProperties, ReactNode } from 'react';

// A unified (git) diff. In "words" mode a removed line and the added line that replaced it are shown as one line, with
// only the changed words marked: struck through in red, added in green. Lines with too little in common stay apart.
type Row = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note' | 'edit'; text: string; a: string; b: string; parts?: Change[] };

function parse(diff: string): Row[] {
  let a = 0, b = 0;
  const rows: Row[] = [];
  for (const l of diff.replace(/\n$/, '').split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (m) { a = +m[1]; b = +m[2]; rows.push({ kind: 'hunk', text: l, a: '', b: '' }); }
    else if (!a && !b && /^(diff |index |---|\+\+\+|new file|deleted file)/.test(l)) continue;
    else if (l.startsWith('diff ')) { a = 0; b = 0; }
    else if (l.startsWith('+')) rows.push({ kind: 'add', text: l.slice(1), a: '', b: String(b++) });
    else if (l.startsWith('-')) rows.push({ kind: 'del', text: l.slice(1), a: String(a++), b: '' });
    else if (l.startsWith('\\')) rows.push({ kind: 'note', text: l, a: '', b: '' });
    else rows.push({ kind: 'ctx', text: l.slice(1), a: String(a++), b: String(b++) });
  }
  return rows;
}

// The word changes between two lines, or null when they share too little (or nothing differs) to be read as one edit.
function words(before: string, after: string): Change[] | null {
  if (before === after || before.length + after.length > 40000) return null;
  const parts = diffWordsWithSpace(before, after);
  const solid = (s: string) => s.replace(/\s+/g, '').length;
  const same = parts.filter((p) => !p.added && !p.removed).reduce((n, p) => n + solid(p.value), 0);
  return same / Math.max(1, solid(before), solid(after)) >= 0.35 ? parts : null;
}

// Within each block of removed-then-added lines, pair each removed line with the first later added line it resembles.
function merge(rows: Row[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== 'del') { out.push(rows[i++]); continue; }
    const dels: Row[] = [], adds: Row[] = [], notes: Row[] = [];
    while (rows[i]?.kind === 'del' || (rows[i]?.kind === 'note' && rows[i + 1]?.kind === 'add')) (rows[i].kind === 'del' ? dels : notes).push(rows[i++]);
    while (rows[i]?.kind === 'add') adds.push(rows[i++]);
    let next = 0;
    const waiting: Row[] = [];
    for (const d of dels) {
      let hit = -1, parts: Change[] | null = null;
      for (let j = next; j < adds.length && j < next + 12; j++) { parts = words(d.text, adds[j].text); if (parts) { hit = j; break; } }
      if (hit < 0) { waiting.push(d); continue; }
      out.push(...waiting.splice(0), ...adds.slice(next, hit), { kind: 'edit', text: '', a: d.a, b: adds[hit].b, parts: parts! });
      next = hit + 1;
    }
    out.push(...waiting, ...adds.slice(next), ...notes);
  }
  return out;
}

const tint = (color: string) => `color-mix(in srgb, var(--mantine-color-${color}-6) 14%, transparent)`;
const strong = (color: string) => `color-mix(in srgb, var(--mantine-color-${color}-6) 34%, transparent)`;
const LINE: Record<Row['kind'], CSSProperties> = {
  hunk: { color: 'var(--mantine-color-blue-6)' }, add: { background: tint('green') }, del: { background: tint('red') },
  ctx: {}, note: { opacity: 0.6 }, edit: { background: tint('yellow') },
};
const MARK: Record<Row['kind'], string> = { hunk: '', add: '+', del: '-', ctx: ' ', note: '', edit: '~' };
const num: CSSProperties = { flex: 'none', width: 36, opacity: 0.5, textAlign: 'right' };

function body(r: Row): ReactNode {
  if (!r.parts) return r.text || ' ';
  return r.parts.map((p, i) => p.added ? <ins key={i} style={{ background: strong('green'), textDecoration: 'none', borderRadius: 2 }}>{p.value}</ins>
    : p.removed ? <del key={i} style={{ background: strong('red'), borderRadius: 2 }}>{p.value}</del>
      : <span key={i}>{p.value}</span>);
}

export function UnifiedDiff({ diff, byWords }: { diff: string; byWords: boolean }) {
  const rows = byWords ? merge(parse(diff)) : parse(diff);
  return (
    <>
      {rows.map((r, i) => (
        <div key={i} style={{ ...LINE[r.kind], display: 'flex', gap: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          <span style={num}>{r.a}</span>
          <span style={num}>{r.b}</span>
          <span style={{ flex: 'none', width: 8, opacity: 0.6 }}>{MARK[r.kind]}</span>
          <span style={{ flex: 1, minWidth: 0 }}>{body(r)}</span>
        </div>
      ))}
    </>
  );
}
