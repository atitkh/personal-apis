// Context documents of a paper: papers/<slug>/context/docs only. Nothing here touches paper/, so nothing reaches Overleaf.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const pg = require('./papersGit');

const DIR = 'context/docs';
const INDEX = 'INDEX.md';
const FILE_MAX = 25 * 1024 * 1024;
const TOTAL_MAX = 200 * 1024 * 1024;
const NAME_MAX = 120;
const DESC_MAX = 300;
const OFFICE_RE = /\.(docx|pptx|xlsx)\.txt$/i;
const KINDS = { docx: 'office', pptx: 'office', xlsx: 'office', pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', md: 'markdown', txt: 'text', csv: 'text', bib: 'text', tex: 'text',
    // More text types that are listed and previewed as text. Any other extension is accepted when the content is plain UTF-8 text.
    jsonl: 'text', ndjson: 'text', json: 'text', tsv: 'text', yaml: 'text', yml: 'text', xml: 'text', log: 'text', toml: 'text', ini: 'text', py: 'text', ipynb: 'text' };
const PARTICIPANT_RE = /\b(participants?|consent|interviews?|transcripts?|demographics?|respondents?|subject ?\d+|p\d{1,3}|raw data|survey responses?|pii)\b/i;

const bad = (code, message, status = 400) => new pg.PaperGitError(status, code, message);
const kindOf = (name) => KINDS[path.extname(name).slice(1).toLowerCase()] || 'other';
// What an upload of this file counts as: a text file with an unlisted extension is text.
const uploadKind = (name) => KINDS[path.extname(name).slice(1).toLowerCase()] || 'text';

// A plain file name: no folders, no leading dot, safe characters, at most NAME_MAX.
function cleanName(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || /[/\\\0]/.test(s) || s.startsWith('.')) throw bad('bad_name', 'name must be a plain file name: no folders and no leading dot.');
    const safe = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '');
    const ext = path.extname(safe).toLowerCase();
    const stem = safe.slice(0, safe.length - ext.length).slice(0, NAME_MAX - ext.length);
    const name = stem + ext;
    if (!stem || name.toLowerCase() === INDEX.toLowerCase()) throw bad('bad_name', 'That file name cannot be used.');
    return name;
}

// Known extensions are accepted as before. Any other file must be plain text: valid UTF-8 with no zero bytes (so a renamed zip, video or program is refused).
function checkType(file, buf) {
    if (KINDS[path.extname(file).slice(1).toLowerCase()]) return;
    let ok = !buf.includes(0);
    if (ok) { try { new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { ok = false; } }
    if (!ok) throw bad('bad_type', 'That file is not plain text. Allowed: PDF, Word, Excel and PowerPoint files, images, and any UTF-8 text file (md, txt, csv, json, jsonl, yaml, xml, log, ...).');
}

function decode(data) {
    if (typeof data !== 'string' || !data) throw bad('bad_request', 'data is required: the file as base64.');
    if (data.length > Math.ceil(FILE_MAX / 3) * 4) throw bad('too_large', 'A file may be at most 25 MB.', 413);
    if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw bad('bad_request', 'data is not valid base64.');
    const buf = Buffer.from(data, 'base64');
    if (buf.length > FILE_MAX) throw bad('too_large', 'A file may be at most 25 MB.', 413);
    return buf;
}

// Files under context/docs (symlinks are skipped).
function walk(abs, sub = '', out = []) {
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return out; }
    for (const e of entries) {
        const rel = sub ? `${sub}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(abs, e.name), rel, out);
        else if (e.isFile()) out.push({ sub: rel, size: fs.statSync(path.join(abs, e.name)).size });
    }
    return out;
}

// Text of a PDF through pdftotext when the machine has it; { status: 'ok' | 'unavailable' | 'failed' | 'empty', text }.
const { withLine, without } = require('./papersDocsIndex');
const { officeText } = require('./officeText');

function pdfText(abs) {
    return new Promise((resolve) => {
        execFile('pdftotext', ['-q', '-enc', 'UTF-8', abs, '-'], { timeout: 60 * 1000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
            if (err) return resolve({ status: err.code === 'ENOENT' ? 'unavailable' : 'failed' });
            resolve(stdout.trim() ? { status: 'ok', text: stdout } : { status: 'empty' });
        });
    });
}

function indexWith(old, names, description) {
    const lines = old.split('\n').filter((l) => !names.some((n) => l.startsWith(`- ${n} — `)));
    const head = lines.join('\n').replace(/\n+$/, '');
    const added = names.map((n) => `- ${n} — ${description || '(no description)'}`).join('\n');
    return `${head ? `${head}\n` : ''}${added}\n`;
}

// One upload = one commit: the file, the PDF's text copy when there is one, and its INDEX.md lines.
function upload(cfg, base, { name, data, description, overwrite } = {}, author) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const file = cleanName(name);
        const buf = decode(data);
        checkType(file, buf);
        const desc = String(description == null ? '' : description).replace(/[\0-\x1f\x7f\u2028\u2029]+/g, ' ').trim().slice(0, DESC_MAX);
        const target = (n) => pg.guard(cfg, base, `${DIR}/${n}`);
        const g = target(file);
        const index = target(INDEX);
        const exists = fs.existsSync(g.abs);
        if (exists && overwrite !== true) throw bad('exists', `${DIR}/${file} already exists: send overwrite: true to replace it.`, 409);

        const files = [{ name: file, g, buf }];
        let textStatus;
        if (kindOf(file) === 'pdf' || kindOf(file) === 'office') {
            const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'paperdoc-'));
            try {
                const src = path.join(tmp, 'in' + path.extname(file).toLowerCase());
                fs.writeFileSync(src, buf);
                const out = kindOf(file) === 'pdf' ? await pdfText(src) : officeText(buf, path.extname(file));
                textStatus = out.status;
                if (out.status === 'ok') {
                    const copy = target(`${file}.txt`);
                    if (fs.existsSync(copy.abs) && overwrite !== true) textStatus = 'exists';
                    else files.push({ name: `${file}.txt`, g: copy, buf: Buffer.from(out.text, 'utf8') });
                }
            } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
        }

        const replaced = new Set(files.map((f) => f.name));
        const used = walk(path.dirname(g.abs)).filter((f) => !replaced.has(f.sub)).reduce((n, f) => n + f.size, 0);
        if (used + files.reduce((n, f) => n + f.buf.length, 0) > TOTAL_MAX) throw bad('docs_full', 'The docs of one paper may total at most 200 MB.', 413);

        const old = fs.existsSync(index.abs) ? fs.readFileSync(index.abs, 'utf8') : '';
        // A replaced PDF that yields no new text must not keep the previous version's copy.
        const stale = exists && textStatus && textStatus !== 'ok' && textStatus !== 'exists' ? target(`${file}.txt`) : null;
        const drop = stale && fs.existsSync(stale.abs) ? stale : null;
        const paths = [...files.map((f) => f.g.rel), index.rel, ...(drop ? [drop.rel] : [])];
        let commit;
        try {
            for (const f of files) pg.writeAtomic(f.g.abs, f.buf);
            if (drop) fs.rmSync(drop.abs, { force: true });
            pg.writeAtomic(index.abs, indexWith(old, files.map((f) => f.name), desc));
            commit = await pg.commitPaths(cfg, paths, `${exists ? 'Replace' : 'Add'} ${g.rel}`, author);
        } catch (err) { await pg.revertPaths(cfg, paths); throw err; }

        const warnings = [];
        if (PARTICIPANT_RE.test(`${file} ${desc}`.replace(/[._-]+/g, ' '))) warnings.push('This looks like it may be participant data. The repo is pushed to Gitea and git keeps every version.');
        if (textStatus && textStatus !== 'ok') warnings.push(`No text copy of the ${kindOf(file) === 'pdf' ? 'PDF' : 'Office file'} was made (${textStatus === 'unavailable' ? 'pdftotext is not installed' : textStatus}).`);
        return {
            status: !commit ? 'unchanged' : exists ? 'replaced' : 'created',
            path: `${DIR}/${file}`, size: buf.length, kind: uploadKind(file), commit,
            ...(textStatus ? { text_copy: textStatus === 'ok' ? `${DIR}/${file}.txt` : null, text_status: textStatus } : {}),
            warnings,
        };
    });
}

// Report only, nothing is written: files without an INDEX.md line, and lines (naming a file) whose file is gone.
// A PDF's text copy beside its PDF needs no line.
function reconcile(index, subs) {
    const files = new Set(subs.filter((s) => s !== INDEX));
    const listed = index.split('\n').map((l) => (/^- (.+?\.[A-Za-z0-9]+) — /.exec(l) || [])[1]).filter(Boolean);
    return {
        missing_from_index: [...files].filter((f) => !listed.includes(f) && !((/\.pdf\.txt$/i.test(f) || OFFICE_RE.test(f)) && files.has(f.slice(0, -4)))),
        index_without_file: [...new Set(listed.filter((n) => !files.has(n)))],
    };
}

// Brings INDEX.md in step in one commit: a '(no description)' line per unlisted file, and the lines of gone files
// removed. All other text stays as it is.
function fixIndex(cfg, base, author) {
    return pg.locked(cfg, async () => {
        await pg.precheck(cfg);
        const index = pg.guard(cfg, base, `${DIR}/${INDEX}`);
        const old = fs.existsSync(index.abs) ? fs.readFileSync(index.abs, 'utf8') : '';
        const flags = reconcile(old, walk(path.dirname(index.abs)).map((f) => f.sub));
        const text = flags.missing_from_index.reduce((t, n) => withLine(t, n), flags.index_without_file.reduce(without, old));
        let commit = null;
        if (text !== old) {
            try {
                pg.writeAtomic(index.abs, text);
                commit = await pg.commitPaths(cfg, [index.rel], `Fix ${index.rel}`, author);
            } catch (err) { await pg.revertPaths(cfg, [index.rel]); throw err; }
        }
        return { status: commit ? 'fixed' : 'unchanged', added: flags.missing_from_index.length, removed: flags.index_without_file.length, commit };
    });
}

// [{ path, size, kind, added_at? }]; added_at is the commit that first added the file. A file with no INDEX.md line has
// missing_from_index: true; the INDEX.md entry has index_without_file: [names] when it lists files that are gone.
async function list(cfg, base) {
    await pg.precheck(cfg);
    const dir = pg.guard(cfg, base, DIR);
    const log = await pg.git(cfg, ['-c', 'core.quotePath=false', 'log', '--no-renames', '--diff-filter=A', '--format=%x01%aI', '--name-only', '--', dir.rel]);
    const added = new Map();
    let at;
    for (const line of (log.code === 0 ? log.stdout : '').split('\n')) {
        if (line.startsWith('\x01')) at = line.slice(1);
        else if (line && !added.has(line)) added.set(line, at); // newest first
    }
    const found = walk(dir.abs).sort((a, b) => a.sub.localeCompare(b.sub));
    const hasIndex = found.some((f) => f.sub === INDEX);
    const flags = reconcile(hasIndex ? fs.readFileSync(path.join(dir.abs, INDEX), 'utf8') : '', found.map((f) => f.sub));
    return found.map((f) => {
        const when = added.get(`${dir.rel}/${f.sub}`);
        return {
            path: `${DIR}/${f.sub}`, size: f.size, kind: kindOf(f.sub), ...(when ? { added_at: when } : {}),
            ...(flags.missing_from_index.includes(f.sub) ? { missing_from_index: true } : {}),
            ...(f.sub === INDEX && flags.index_without_file.length ? { index_without_file: flags.index_without_file } : {}),
        };
    });
}

const RAW_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

// An existing image or PDF under context/docs, as { abs, name, type }.
function raw(cfg, base, sub) {
    const g = pg.guard(cfg, base, sub, { mustExist: true });
    if (!g.sub.startsWith(`${DIR}/`)) throw bad('bad_path', `path must be inside ${DIR}/.`);
    const type = RAW_TYPES[path.extname(g.abs).slice(1).toLowerCase()];
    if (!type || !fs.statSync(g.abs).isFile()) throw bad('bad_type', 'Only images and PDFs can be shown.');
    return { abs: g.abs, name: path.basename(g.abs), type };
}

module.exports = { raw, upload, list, reconcile, fixIndex, cleanName, FILE_MAX, TOTAL_MAX };
