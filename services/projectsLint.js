// Publish lint: what a project's public text must not give away. Used by the admin API before a project is published
// (0 -> 1) and when a published project's public fields change. It looks at the public fields only (title, summary,
// page, tech, categories, date, image, video, links, doi, extras) and answers findings { kind, field, excerpt }.
// An excerpt is a short piece of context; a token is cut to its first characters, never shown whole.

const KINDS = {
    private_ip: 'Private address',
    local_host: 'Local host name',
    own_host: 'Host from where it lives or runs',
    absolute_path: 'Absolute path',
    token: 'Token or key',
};

const OCT = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const NOT_IN_NUMBER = '(?<![\\d.])';
const IP_END = '(?![\\d]|\\.\\d)';
const IP = new RegExp(`${NOT_IN_NUMBER}(?:10\\.${OCT}\\.${OCT}\\.${OCT}|192\\.168\\.${OCT}\\.${OCT}|172\\.(?:1[6-9]|2\\d|3[01])\\.${OCT}\\.${OCT}|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.${OCT}\\.${OCT}|127\\.${OCT}\\.${OCT}\\.${OCT})${IP_END}`, 'g');
const LOCALHOST = /(?<![\w.-])localhost(?![\w-])/gi;
const DOT_LOCAL = /(?<![\w.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.local(?![\w-]|\.\w)/gi;
const PATHS = /(?<![\w:/.~-])\/(?:home|media|mnt|Users|root)\/[^\s"'<>)\]]*|(?<![\w])[A-Za-z]:\\[^\s"'<>)\]]*/g;
const TOKENS = /(?<![\w-])(?:(?:pak|hat|hrt)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,})/g;

const MAX_FINDINGS = 40;
const MIN_HOST = 3;
const SKIP_EXTRAS = ['_legacy'];

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// The text of one field, as one string (lists and objects flattened to their strings).
function textOf(v, skip = []) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map((x) => textOf(x)).join('\n');
    if (typeof v === 'object') return Object.keys(v).filter((k) => !skip.includes(k)).map((k) => `${k}: ${textOf(v[k])}`).join('\n');
    return '';
}

const SCANNED = ['title', 'summary', 'page_md', 'tech', 'categories', 'date_text', 'image', 'video', 'links', 'doi', 'extras'];

// Host names and addresses the project says it lives on: location hosts, deployment hosts and the host of a deployment url.
function ownHosts(p) {
    const out = new Set();
    const add = (s) => {
        const t = String(s || '').trim().toLowerCase();
        if (t.length >= MIN_HOST) out.add(t);
    };
    // A linked machine also counts by its aliases (its hostnames), which the project may not use as its host text.
    for (const l of Array.isArray(p.locations) ? p.locations : []) { add(l && l.host); for (const a of (l && l.host_aliases) || []) add(a); }
    for (const d of Array.isArray(p.deployments) ? p.deployments : []) {
        if (!d) continue;
        add(d.host);
        for (const a of d.host_aliases || []) add(a);
        const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@\s]*@)?([^/:?#\s]+)/i.exec(String(d.url || '').trim());
        add(m ? m[1] : d.url && !/[\s/]/.test(String(d.url)) ? d.url : null);
    }
    return [...out];
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function context(text, at, len) {
    const from = Math.max(0, at - 16);
    const to = Math.min(text.length, at + len + 16);
    return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ')}${to < text.length ? '…' : ''}`;
}

function scan(text, field, hosts, found) {
    const hit = (kind, re, show) => {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
            if (m[0] === '') { re.lastIndex++; continue; }
            const excerpt = show ? show(m, text) : context(text, m.index, m[0].length);
            found.push({ kind, field, excerpt: clip(excerpt, 90), match: m[0].toLowerCase() });
        }
    };
    hit('private_ip', IP);
    hit('local_host', LOCALHOST);
    hit('local_host', DOT_LOCAL);
    hit('absolute_path', PATHS);
    // A token is cut to its first characters, and the context around it is not shown at all.
    hit('token', TOKENS, (m) => `${m[0].slice(0, 4)}${m[0].slice(4, 6)}… (${m[0].length} characters)`);
    for (const host of hosts) {
        hit('own_host', new RegExp(`(?<![\\w.-])${escapeRe(host)}(?![\\w-]|\\.[a-z0-9])`, 'gi'));
    }
}

// lint(project) -> [{ kind, field, excerpt }], empty when clean. `project` is the shape projects.get() answers.
function lint(project) {
    const p = project || {};
    const hosts = ownHosts(p);
    const found = [];
    for (const field of SCANNED) {
        const text = textOf(p[field], field === 'extras' ? SKIP_EXTRAS : []);
        if (text) scan(text, field, hosts, found);
    }
    const seen = new Set();
    const out = [];
    for (const f of found) {
        const key = `${f.kind}|${f.field}|${f.match}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: f.kind, label: KINDS[f.kind], field: f.field, excerpt: f.excerpt });
        if (out.length >= MAX_FINDINGS) break;
    }
    return out;
}

module.exports = { lint, ownHosts, KINDS, SCANNED, MAX_FINDINGS };
