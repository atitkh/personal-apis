// Reads the free-text notes of a device or network entity into machine fields (services/machines.js): role, os, cpu, ram, gpu,
// storage. Used once by scripts/extract-machine-specs.js. NEVER GUESSES: a field is filled only when the note states it in a form
// this parser knows, and everything it did not use is listed back as `unparsed`.
//
// The note formats it knows (written by hand and by the Tailscale sync):
//   "Device. HP EliteDesk 800 G3 (i5-6500, 16 GB), Ubuntu 24.04. Main Docker host: runs the OpenClaw gateway, Gitea ... SSH is key-only."
//   "Device. Lenovo Legion 7i laptop, Windows (i9-10980HK, 32 GB, RTX 2080 Super 8 GB). On the tailnet as atit-pc."
//   "Device. Windows. On the tailnet as eac-st-23."            "Network. Free hosting for Streamlit apps, deployed from a GitHub repo."
// Sentences: the first is the HARDWARE sentence when it has a digit, a bracket or is only an operating system; then cpu, ram, gpu
// and storage come from its bracket list (a "8 GB / 256 GB" pair has no labels and is left unparsed) and the os from a known
// operating-system name in it. A sentence "ZFS pools: ..." is the storage. The ROLE is the first remaining sentence that is not
// noise ("On the tailnet as ...", "Added <date>"), cut before a colon or semicolon (what the machine runs stays in the notes).
// When the first sentence has no digit and no bracket it is the role itself (a network, or a server described in words).
// A field with two different candidates is a CONFLICT and is not filled.

const FIELDS = ['role', 'os', 'cpu', 'ram', 'gpu', 'storage'];

const OS_RE = /\b(Ubuntu(?: Server)?(?: \d{2}\.\d{2}(?: LTS)?)?|Windows(?: (?:10|11|Server \d{4}))?|macOS(?: [A-Z][a-z]+)?|iOS|iPadOS|Android|Armbian|Debian(?: \d+)?|Raspberry Pi OS|TrueNAS (?:SCALE|CORE)|Fedora|Arch Linux|Linux)\b/;
const CPU_RE = /^(?:Intel )?(?:Core )?(?:i[3579]-\d{3,5}[A-Z]{0,3}|Xeon [A-Za-z0-9-]+(?: v\d)?|Ryzen \d [A-Za-z0-9]+|Allwinner [A-Z]\d+|Apple M\d(?: Pro| Max| Ultra)?|Celeron [A-Za-z0-9-]+|Pentium [A-Za-z0-9-]+)$/i;
const GPU_RE = /^(?:NVIDIA |GeForce )?(?:RTX|GTX|Quadro|Radeon|Arc)\b.*$/i;
const RAM_RE = /^\d+(?:\.\d+)? ?GB(?: (?:ECC|DDR\d|LPDDR\d))?$/i;
const STORAGE_RE = /^\d+(?:\.\d+)? ?(?:GB|TB) (?:NVMe|SSD|HDD|eMMC)(?: .*)?$/i;
const NOISE_RE = /^(?:on the tailnet as\b|added \d{4}-\d{2}-\d{2}$|hostname\b)/i;
const clean = (s) => String(s).replace(/\s+/g, ' ').trim();

// Sentences: split at ". " before a capital letter or a digit; dots inside names (atitkh.github.io, 24.04) stay.
function sentences(text) {
    return clean(text).split(/\.\s+(?=[A-Z0-9])/).map((s) => s.replace(/\.$/, '').trim()).filter(Boolean);
}

// "A, B (C, D), E" -> top-level pieces and the bracket contents.
function brackets(s) {
    const items = [];
    let outside = '';
    let depth = 0;
    let cur = '';
    for (const ch of s) {
        if (ch === '(') { if (depth === 0) { cur = ''; } else cur += ch; depth++; continue; }
        if (ch === ')' && depth > 0) { depth--; if (depth === 0) { items.push(cur); } else cur += ch; continue; }
        if (depth > 0) cur += ch; else outside += ch;
    }
    return { outside: clean(outside), groups: items };
}

function roleOf(sentence) {
    let s = sentence;
    const colon = s.indexOf(':');
    if (colon > 0 && colon <= 60 && !s.slice(0, colon).includes('(')) s = s.slice(0, colon);
    else if (s.includes(';')) s = s.slice(0, s.indexOf(';'));
    s = clean(s).replace(/,?\s*on the tailnet as \S+$/i, '');
    return s;
}

// -> { fields: {role, os, cpu, ram, gpu, storage (null = not stated)}, conflicts: [{field, values}], unparsed: [text] }
function parse(notes, { kind } = {}) {
    const found = Object.fromEntries(FIELDS.map((f) => [f, []]));
    const unparsed = [];
    const put = (f, v) => { if (v && !found[f].includes(v)) found[f].push(v); };
    let text = clean(notes || '');
    text = text.replace(/^(?:device|network|service)\.\s*/i, '');
    const sents = sentences(text);
    let i = 0;
    const first = sents[0];
    const hardware = first && (/[0-9(]/.test(first) || OS_RE.test(first) && first.replace(OS_RE, '').replace(/[\s.,]/g, '') === '') && kind !== 'network';
    if (hardware) {
        i = 1;
        const { outside, groups } = brackets(first);
        const osm = OS_RE.exec(outside);
        if (osm) put('os', osm[1]);
        const rest = osm ? clean(outside.replace(osm[0], '')).replace(/^[,\s]+|[,\s]+$/g, '') : outside;
        const model = clean(rest.replace(/\brunning\b/i, '').replace(/\s+,/g, ',')).replace(/^[,\s]+|[,\s]+$/g, '');
        if (model) unparsed.push(`${model} (hardware model, not a field)`);
        for (const g of groups) {
            for (const raw of g.split(',')) {
                const it = clean(raw);
                if (!it) continue;
                if (GPU_RE.test(it)) put('gpu', it);
                else if (CPU_RE.test(it)) put('cpu', it);
                else if (RAM_RE.test(it)) put('ram', it);
                else if (STORAGE_RE.test(it)) put('storage', it);
                else unparsed.push(`(${it})`);
            }
        }
    }
    for (; i < sents.length; i++) {
        const s = sents[i];
        if (NOISE_RE.test(s)) { unparsed.push(s); continue; }
        if (/^zfs pools?:/i.test(s)) { put('storage', s); continue; }
        if (OS_RE.test(s) && s.replace(OS_RE, '').replace(/[\s.,]/g, '') === '') { put('os', OS_RE.exec(s)[1]); continue; }
        if (!found.role.length && !/^(?:planned|ssh|shared with)\b/i.test(s)) {
            const r = roleOf(s);
            if (r && r.length <= 200) { put('role', r); if (r.length < clean(s).length) unparsed.push(clean(s).slice(r.length).replace(/^[:;,\s]+/, '')); continue; }
        }
        unparsed.push(s);
    }
    const conflicts = FIELDS.filter((f) => found[f].length > 1).map((f) => ({ field: f, values: found[f] }));
    const fields = Object.fromEntries(FIELDS.map((f) => [f, found[f].length === 1 ? found[f][0] : null]));
    return { fields, conflicts, unparsed };
}

const SPECS = ['os', 'cpu', 'ram', 'gpu', 'storage'];

// What the apply gate asks of a DEVICE: a role and at least one spec, no conflict.
function complete(result) {
    const f = result.fields;
    return Boolean(f.role) && SPECS.some((k) => f[k]) && !result.conflicts.length;
}

module.exports = { FIELDS, SPECS, parse, complete, sentences };
