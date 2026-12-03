// Cheap citation and reference check for a paper's files (the idea of scripts/check_citations.py in Papers-Hub, in plain JS, no TeX install):
//   \cite*{keys} against the .bib entries  -> missing keys, unused entries, placeholder keys (TODO, FIXME, XXX, ?)
//   \ref*{labels} against \label{...}       -> undefined references, unused labels (info)
// Commented lines (% not preceded by a backslash) are ignored. Works on { path, text } pairs, so it never touches git itself.
const CITE_RE = /\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^}]*)\}/g;
const REF_RE = /\\(?:[A-Za-z]*ref|[Cc]ref|vref|Vref|autoref|nameref|pageref|labelcref)\*?\s*\{([^}]*)\}/g;
const LABEL_RE = /\\label\s*\{([^}]*)\}/g;
const BIB_RE = /@([A-Za-z]+)\s*[{(]\s*([^,\s}]+)\s*,/g;
const PLACEHOLDER_RE = /^(?:\?+|todo|fixme|xxx|tbd|cite|key|citation)$|todo|fixme|xxx/i;
const SKIP_BIB = new Set(['comment', 'string', 'preamble']);

function stripComments(text) {
    return text.split('\n').map((l) => {
        for (let i = 0; i < l.length; i++) if (l[i] === '%' && (i === 0 || l[i - 1] !== '\\')) return l.slice(0, i);
        return l;
    }).join('\n');
}

const keysIn = (s) => s.split(',').map((k) => k.trim()).filter(Boolean);
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

// files: [{ path, text }]. Returns the findings and counts.
function check(files) {
    const tex = files.filter((f) => /\.tex$/i.test(f.path));
    const bib = files.filter((f) => /\.bib$/i.test(f.path));
    const entries = new Map(); // key -> { path, duplicate }
    const duplicates = [];
    for (const f of bib) {
        BIB_RE.lastIndex = 0;
        let m;
        while ((m = BIB_RE.exec(f.text))) {
            if (SKIP_BIB.has(m[1].toLowerCase())) continue;
            if (entries.has(m[2])) duplicates.push({ key: m[2], path: f.path, first: entries.get(m[2]).path });
            else entries.set(m[2], { path: f.path });
        }
    }
    const cited = new Map(); // key -> [{ path, line }]
    let nociteAll = false;
    const placeholders = [];
    const refs = new Map();
    const labels = new Map();
    for (const f of tex) {
        const text = stripComments(f.text);
        for (const [re, sink] of [[CITE_RE, 'cite'], [REF_RE, 'ref'], [LABEL_RE, 'label']]) {
            re.lastIndex = 0;
            let m;
            while ((m = re.exec(text))) {
                const at = { path: f.path, line: lineOf(text, m.index) };
                for (const k of keysIn(m[1])) {
                    if (sink === 'cite') {
                        if (k === '*' && /\\nocite/.test(m[0])) { nociteAll = true; continue; }
                        (cited.get(k) || cited.set(k, []).get(k)).push(at);
                        if (PLACEHOLDER_RE.test(k)) placeholders.push({ key: k, ...at });
                    } else if (sink === 'ref') (refs.get(k) || refs.set(k, []).get(k)).push(at);
                    else (labels.get(k) || labels.set(k, []).get(k)).push(at);
                }
            }
        }
    }
    const missing = [...cited].filter(([k]) => !entries.has(k) && !PLACEHOLDER_RE.test(k)).map(([key, at]) => ({ key, ...at[0], uses: at.length }));
    const unused = nociteAll || !bib.length ? [] : [...entries].filter(([k]) => !cited.has(k)).map(([key, e]) => ({ key, path: e.path }));
    const undefinedRefs = [...refs].filter(([k]) => !labels.has(k)).map(([key, at]) => ({ key, ...at[0], uses: at.length }));
    const unusedLabels = [...labels].filter(([k]) => !refs.has(k)).map(([key, at]) => ({ key, ...at[0] }));
    const multiLabels = [...labels].filter(([, at]) => at.length > 1).map(([key, at]) => ({ key, defined: at.length, first: at[0] }));
    const problems = missing.length + placeholders.length + undefinedRefs.length + duplicates.length + multiLabels.length;
    return {
        ok: problems === 0,
        counts: { tex_files: tex.length, bib_files: bib.length, bib_entries: entries.size, cited_keys: cited.size, labels: labels.size, refs: refs.size },
        missing_keys: missing, placeholder_keys: placeholders, undefined_refs: undefinedRefs, duplicate_bib_keys: duplicates, duplicate_labels: multiLabels,
        unused_bib_entries: unused, unused_labels: unusedLabels,
        note: 'Problems: missing_keys, placeholder_keys, undefined_refs and the duplicates. unused_* are hints only (a bib entry may be kept for later). Commented lines are ignored.',
    };
}

module.exports = { check, stripComments };
