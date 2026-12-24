// Finds every outside picture, animation and 3D file the public portfolio uses, and copies them into the hub's store.
//   node scripts/portfolio-media-import.js [--site-urls FILE] [--json FILE]          dry run: downloads, measures, writes nothing
//   node scripts/portfolio-media-import.js --copy [--site-urls FILE]                 also stores the files (no link is changed)
// --site-urls: a text file with one address per line, for files the website's own code uses (the 3D gallery).
//   node scripts/portfolio-media-import.js --own [--copy]                            the same for the files in our own older
//     folders (/portfolio/atit/img|pdf|gif) that a record or a publication card uses; their old addresses then forward
// Badges (img.shields.io) are drawn live and stay where they are.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const media = require('../services/portfolioMedia');
const projection = require('../services/portfolioProjection');

const FALLBACK_IMAGE = 'https://i.imgur.com/cyFcMd7.jpeg'; // routes/portfolio/portfolio.js: generated publication cards
const SKIP_HOSTS = new Set(['img.shields.io', 'api.atitkharel.com.np']);
const LOOKS_LIKE_MEDIA = /\.(png|jpe?g|gif|webp)(?:[?#]|$)/i;
const outside = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !SKIP_HOSTS.has(x.hostname); } catch (e) { return false; } };

const inPage = (text) => [...String(text || '').matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)|<(?:img|source)\b[^>]*?\bsrc\s*=\s*["']([^"']+)/gi)].map((m) => m[1] || m[2]);
const inJson = (text) => [...String(text || '').matchAll(/https?:[^"\s\\]+/g)].map((m) => m[0]).filter((u) => LOOKS_LIKE_MEDIA.test(u));

// Map: address -> { site, uses: [where] }
function collect(conn, siteUrls = []) {
    const found = new Map();
    const add = (url, use, site = false) => {
        if (!url || !outside(url)) return;
        const f = found.get(url) || { site: false, uses: [] };
        f.site = f.site || site;
        if (!f.uses.includes(use)) f.uses.push(use);
        found.set(url, f);
    };
    for (const u of siteUrls) add(u, 'website code', true);
    add(FALLBACK_IMAGE, 'publication cards', true);
    const { highlights } = projection.build(conn);
    for (const p of conn.prepare('SELECT id, public_id, title, image, video, links, extras, page_md FROM projects UNION ALL SELECT id, public_id, title, image, video, links, extras, page_md FROM portfolio_entries').all()) {
        const who = `project ${p.public_id == null ? `(db ${p.id})` : p.public_id} ${p.title}`;
        add(p.image, `${who}: image`);
        add(p.video, `${who}: video`);
        for (const u of inJson(p.links)) add(u, `${who}: links`);
        for (const u of inJson(p.extras)) add(u, `${who}: extras`);
        for (const u of inPage(p.page_md)) add(u, `${who}: page`);
    }
    for (const e of highlights) {
        const who = `highlight ${e.id} ${e.title}`;
        for (const u of inJson(JSON.stringify(e))) add(u, `${who}: entry`);
        for (const u of inPage(projection.page(e.id, conn).text)) add(u, `${who}: page`);
    }
    return found;
}

// Our own older files in use: address -> the file in the folder. Papers' files count: the publication cards ask for them by DOI.
function collectOwn(conn) {
    const texts = conn.prepare('SELECT image, video, links, extras, page_md FROM projects UNION ALL SELECT image, video, links, extras, page_md FROM portfolio_entries').all().flatMap((p) => Object.values(p));
    for (const e of projection.build(conn).highlights) texts.push(JSON.stringify(e), projection.page(e.id, conn).text);
    const urls = new Set(texts.flatMap((t) => (typeof t === 'string' ? t.match(/https:\/\/api\.atitkharel\.com\.np\/portfolio\/atit\/(?:img|pdf|gif)\?id=[^\s"'<>)\\]+/g) || [] : [])));
    for (const [folder, ext] of [['img', '.png'], ['pdf', '.pdf']]) {
        for (const top of fs.readdirSync(path.join(projection.ATIT_DIR, folder)).filter((d) => /^10\.\d{4,9}$/.test(d))) {
            for (const f of fs.readdirSync(path.join(projection.ATIT_DIR, folder, top))) if (f.endsWith(ext)) urls.add(`${media.OLD}${folder}?id=${top}/${f.slice(0, -ext.length)}`);
        }
    }
    const moved = media.oldLinks(conn);
    const out = new Map();
    for (const url of urls) {
        const [key] = projection.refsIn([url]);
        if (moved.has(key)) continue;
        const kind = key.slice(0, 3);
        out.set(url, path.join(projection.ATIT_DIR, kind === 'pdf' ? 'pdf' : 'img', `${key.slice(4)}.${kind === 'img' ? 'png' : kind}`));
    }
    return out;
}

async function download(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000), headers: { Accept: 'image/*,*/*;q=0.5', 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Imgur answers a removed picture with a redirect to its placeholder, not with an error.
    if (/\/removed\.png$/.test(new URL(res.url).pathname)) throw new Error('removed at the source');
    if (Number(res.headers.get('content-length')) > media.MAX_BYTES) throw new Error('larger than 40 MB');
    return Buffer.from(await res.arrayBuffer());
}

async function run(conn, { siteUrls = [], copy = false, own = false, fetchFile = download, pause = 300 } = {}) {
    const report = [];
    const ours = own ? collectOwn(conn) : null;
    if (own) { fetchFile = async (url) => fs.readFileSync(ours.get(url)); pause = 0; }
    const list = own ? [...ours.keys()].map((url) => [url, { site: false, uses: ['our own folder'] }]) : collect(conn, siteUrls);
    for (const [url, { site, uses }] of list) {
        const row = { url, site, uses };
        try {
            const raw = await fetchFile(url);
            row.source_bytes = raw.length;
            const { ext, data, animated } = await media.prepare(raw);
            Object.assign(row, { ext, animated, bytes: data.length });
            if (copy) row.name = (await media.store(conn, raw, { sourceUrl: url, site, actor: 'portfolio-media-import' })).name;
        } catch (err) {
            row.error = err.message;
        }
        report.push(row);
        if (pause) await new Promise((r) => setTimeout(r, pause));
    }
    return report;
}

module.exports = { collect, collectOwn, run };

if (require.main === module) {
    const args = process.argv.slice(2);
    const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const siteUrls = opt('--site-urls') ? fs.readFileSync(opt('--site-urls'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : [];
    const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
    run(db.get(), { siteUrls, copy: args.includes('--copy'), own: args.includes('--own') }).then((report) => {
        if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(report, null, 1));
        const ok = report.filter((r) => !r.error);
        const sum = (list, k) => mb(list.reduce((n, r) => n + r[k], 0));
        for (const [label, list] of [['pictures', ok.filter((r) => r.ext === 'webp' && !r.animated)], ['animations', ok.filter((r) => r.animated)], ['PDFs', ok.filter((r) => r.ext === 'pdf')], ['3D files', ok.filter((r) => !['webp', 'pdf'].includes(r.ext))]]) {
            console.log(`${label}: ${list.length}, ${sum(list, 'source_bytes')} now, ${sum(list, 'bytes')} stored`);
        }
        console.log('largest stored:');
        for (const r of [...ok].sort((a, b) => b.bytes - a.bytes).slice(0, 8)) console.log(`  ${mb(r.source_bytes)} -> ${mb(r.bytes)}  ${r.url.split('?')[0]}  (${r.uses[0]})`);
        const failed = report.filter((r) => r.error);
        console.log(`failed: ${failed.length}`);
        for (const r of failed) console.log(`  ${r.error}: ${r.url.split('?')[0]}  (${r.uses.join('; ')})`);
        console.log(args.includes('--copy') ? 'Files stored. No link was changed.' : 'Dry run: nothing was written.');
    }).catch((err) => { console.error(err); process.exitCode = 1; });
}
