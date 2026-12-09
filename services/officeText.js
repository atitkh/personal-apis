'use strict';
// Plain text of Word (.docx), PowerPoint (.pptx) and Excel (.xlsx) files without any converter:
// these are zip files of XML, so a small zip reader (Node zlib only) and tag matching are enough.
// Returns { status: 'ok' | 'empty' | 'failed', text }. Never throws.
const zlib = require('zlib');

const ENTRY_MAX = 50 * 1024 * 1024; // one unpacked XML part
const TOTAL_UNPACK_MAX = 200 * 1024 * 1024; // all parts read from one file (zip bomb guard)

// Central directory -> Map(name -> { method, csize, usize, offset }).
function zipEntries(buf) {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const out = new Map();
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
        const method = buf.readUInt16LE(p + 10);
        const csize = buf.readUInt32LE(p + 20);
        const usize = buf.readUInt32LE(p + 24);
        const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
        const offset = buf.readUInt32LE(p + 42);
        out.set(buf.toString('utf8', p + 46, p + 46 + nlen), { method, csize, usize, offset });
        p += 46 + nlen + elen + clen;
    }
    return out;
}

function reader(buf) {
    const entries = zipEntries(buf);
    let unpacked = 0;
    const read = (name) => {
        const e = entries.get(name);
        if (!e) return null;
        if (e.usize > ENTRY_MAX) throw new Error('part too large');
        unpacked += e.usize;
        if (unpacked > TOTAL_UNPACK_MAX) throw new Error('file unpacks too large');
        if (buf.readUInt32LE(e.offset) !== 0x04034b50) throw new Error('bad zip entry');
        const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
        const raw = buf.subarray(start, start + e.csize);
        if (e.method === 0) return raw.toString('utf8');
        if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: ENTRY_MAX }).toString('utf8');
        throw new Error('unsupported zip compression');
    };
    return { names: [...entries.keys()], read };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, g) => {
    if (g[0] !== '#') return ENT[g.toLowerCase()];
    const cp = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
});

// Text of paragraphs: <p ...>...</p> pieces made of <t>text</t>, tabs and line breaks. `ns` is the tag prefix (w or a).
function paragraphs(xml, ns) {
    const out = [];
    const para = new RegExp(`<${ns}:p\\s*/>|<${ns}:p[ >][\\s\\S]*?</${ns}:p>`, 'g');
    const piece = new RegExp(`<${ns}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${ns}:t>|<${ns}:tab\\s*/>|<${ns}:br\\s*/>`, 'g');
    for (const p of xml.match(para) || []) {
        let line = '';
        for (const m of p.matchAll(piece)) line += m[1] != null ? decode(m[1]) : m[0].includes(':tab') ? '\t' : '\n';
        out.push(line);
    }
    return out;
}

const num = (name, re) => { const m = re.exec(name); return m ? parseInt(m[1], 10) : 0; };

function docx(z) {
    const parts = ['word/document.xml', ...z.names.filter((n) => /^word\/(footnotes|endnotes)\.xml$/.test(n))];
    return parts.map((n) => paragraphs(z.read(n) || '', 'w').join('\n')).join('\n\n');
}

function pptx(z) {
    const slides = z.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a, /(\d+)\.xml$/) - num(b, /(\d+)\.xml$/));
    return slides.map((n) => {
        const k = num(n, /(\d+)\.xml$/);
        const notes = z.read(`ppt/notesSlides/notesSlide${k}.xml`);
        const noteText = notes ? paragraphs(notes, 'a').filter((l) => l.trim()).join('\n') : '';
        return `Slide ${k}\n${paragraphs(z.read(n), 'a').join('\n')}${noteText ? `\n\nNotes:\n${noteText}` : ''}`;
    }).join('\n\n');
}

function colIndex(ref) { // "AB12" -> 27 (0-based)
    let n = 0;
    for (const ch of /^[A-Z]+/.exec(ref)?.[0] || '') n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}

function xlsx(z) {
    const shared = [];
    const ss = z.read('xl/sharedStrings.xml');
    if (ss) for (const si of ss.match(/<si>[\s\S]*?<\/si>|<si\/>/g) || []) shared.push([...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join(''));
    const wb = z.read('xl/workbook.xml') || '';
    const names = [...wb.matchAll(/<sheet\s[^>]*?name="([^"]*)"/g)].map((m) => decode(m[1]));
    const sheets = z.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => num(a, /(\d+)\.xml$/) - num(b, /(\d+)\.xml$/));
    return sheets.map((n, i) => {
        const rows = [];
        for (const r of z.read(n).match(/<row[ >][\s\S]*?<\/row>/g) || []) {
            const cells = [];
            for (const c of r.match(/<c\s[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
                const ref = /\sr="([A-Z]+\d+)"/.exec(c)?.[1];
                const type = /\st="(\w+)"/.exec(c)?.[1];
                const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
                let val = '';
                if (type === 's' && v != null) val = shared[parseInt(v, 10)] ?? '';
                else if (type === 'inlineStr') val = [...c.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');
                else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
                else if (v != null) val = decode(v);
                if (ref) cells[colIndex(ref)] = val.replace(/[\t\r\n]+/g, ' ');
            }
            rows.push(Array.from(cells, (x) => x ?? '').join('\t'));
        }
        return `Sheet: ${names[i] || `Sheet${i + 1}`}\n${rows.join('\n')}`;
    }).join('\n\n');
}

function officeText(buf, ext) {
    try {
        const z = reader(buf);
        const e = String(ext).replace(/^\./, '').toLowerCase();
        const text = e === 'docx' ? docx(z) : e === 'pptx' ? pptx(z) : e === 'xlsx' ? xlsx(z) : null;
        if (text == null) return { status: 'failed' };
        return text.trim() ? { status: 'ok', text: `${text.replace(/\n{3,}/g, '\n\n').trim()}\n` } : { status: 'empty' };
    } catch { return { status: 'failed' }; }
}

module.exports = { officeText };
