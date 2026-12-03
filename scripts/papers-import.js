#!/usr/bin/env node
// Creates the six Papers-Hub paper records through the papers service (idempotent: a slug that exists is skipped).
// Dry run by default: prints what would be created and writes nothing. Briefs are deterministic (title + first plain paragraph of
// the paper's INSTRUCTIONS.md / CLAUDE.md, else outline.md). Deadlines are never guessed.
//   docker exec personal-hub node scripts/papers-import.js --repo /papers/repo            (dry run)
//   docker exec personal-hub node scripts/papers-import.js --repo /papers/repo --apply
// Options: --repo <dir> (default /papers/repo; reads the new layout or the old one), --apply, --db <hub.db>, --verbose (print briefs).
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const value = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const repo = path.resolve(value('--repo') || '/papers/repo');

const BRIEF_BUDGET = 1400; // the hard limit is 1500
const PAPERS = [
    { slug: 'sentineltwin', from: 'CCI/CIE', title: 'REAL-CIE: Expanding Access to Cyber-Physical Laboratories through Digital Twins, Extended Reality, and Engineered Controls', status: 'drafting', venue: null, tags: ['cci'], projects: ['cci-digital-twin'] },
    { slug: 'qterra', from: 'Quantum/QTerra', title: 'QTerra: Immersive Analytics for Exploring and Debugging Variational Quantum Circuits', status: 'drafting', venue: null, tags: ['quantum'], projects: [] },
    { slug: 'masters-thesis', from: 'Thesis/Masters', title: 'Reflective Telemetry Replay for Performance Analysis in Extended Reality', status: 'published', venue: 'UA Little Rock MS thesis (ProQuest 32677152, 2026)', tags: ['thesis'], projects: ['dataecho'] },
    { slug: 'locxr-2026', from: 'DataEcho/LocXR 2026', title: 'DataEcho: Reflective Telemetry Replay for Studying Navigation Strategy Refinement in XR', status: 'drafting', venue: 'IEEE VR 2026 LocXR workshop', tags: ['dataecho'], projects: ['dataecho'] },
    { slug: 'asyncvr-socialdev', from: 'AsyncVR/SocialDev', title: 'Tracing Collective Knowledge Construction in Asymmetric VR-Desktop Collaboration', status: 'drafting', venue: 'IEEE VR 2027', tags: ['asyncvr'], projects: [], projectMatch: /asymmetric/i },
    { slug: 'chi-2027-dominant-hand', from: 'CHI/2027/DominantHand', title: 'CHI 2027: Dominant Hand', status: 'drafting', venue: 'CHI 2027', tags: ['chi'], projects: [] },
];

function readFirst(rels) {
    for (const rel of rels) {
        const abs = path.join(repo, rel);
        if (fs.existsSync(abs)) return fs.readFileSync(abs, 'utf8');
    }
    return null;
}

// First paragraph that is prose: not a heading, not the Claude Code boilerplate, not a PAPER TITLE line, not a table or fence.
function firstParagraph(text) {
    if (!text) return '';
    for (const raw of text.replace(/\r/g, '').split(/\n\s*\n/)) {
        const p = raw.trim();
        if (!p || /^(#|```|\||>|-{3,}|\*{3,})/.test(p)) continue;
        if (/^This file provides guidance/i.test(p) || /^PAPER TITLE:/i.test(p)) continue;
        return p.replace(/\s*\n\s*/g, ' ').replace(/[*_`]{1,3}/g, '').replace(/\s+/g, ' ');
    }
    return '';
}

function cut(s, max) {
    if (s.length <= max) return s;
    const t = s.slice(0, max - 1);
    const sp = t.lastIndexOf(' ');
    return (sp > max * 0.6 ? t.slice(0, sp) : t).replace(/[ ,;:.-]+$/, '') + '…';
}

function briefFor(p) {
    const instr = readFirst([`papers/${p.slug}/context/INSTRUCTIONS.md`, `${p.from}/CLAUDE.md`]);
    const outline = readFirst([`papers/${p.slug}/context/outline.md`, `${p.from}/outline.md`]);
    const para = firstParagraph(instr) || firstParagraph(outline);
    const head = p.title;
    if (!para) return head;
    return cut(`${head}\n\n${para}`, BRIEF_BUDGET);
}

function projectSlugs(db, p) {
    const found = [];
    for (const s of p.projects) if (db.prepare('SELECT slug FROM projects WHERE slug = ? COLLATE NOCASE').get(s)) found.push(s);
    if (p.projectMatch) {
        const hit = db.prepare('SELECT slug, title FROM projects').all().find((r) => p.projectMatch.test(r.slug) || p.projectMatch.test(r.title || ''));
        if (hit) found.push(hit.slug);
    }
    return [...new Set(found)];
}

try {
    const dbMod = require('../db');
    const papers = require('../services/papers');
    const audit = require('../services/audit');
    const db = value('--db') ? dbMod.open(value('--db')) : dbMod.get();
    const applying = flag('--apply');
    const report = { dry_run: !applying, created: 0, skipped: 0, items: [] };
    for (const p of PAPERS) {
        const exists = !!db.prepare('SELECT 1 FROM papers WHERE slug = ? COLLATE NOCASE').get(p.slug);
        const linked = projectSlugs(db, p);
        const input = { slug: p.slug, title: p.title, status: p.status, venue: p.venue, tags: p.tags, brief: briefFor(p), projects: linked };
        const item = { slug: p.slug, action: exists ? 'skip-exists' : (applying ? 'created' : 'would-create'), status: p.status, tags: p.tags.join(','), projects: linked.join(',') || '-', brief_chars: input.brief.length };
        if (!exists) {
            if (applying) papers.create(db, input, 'import-script', { admin: true, source: 'import' });
            else validateOnly(papers, db, input);
            report.created++;
        } else report.skipped++;
        if (flag('--verbose')) item.brief = input.brief;
        report.items.push(item);
    }
    if (applying && report.created > 0) audit.record(db, 'import-script', 'papers_imported', `created=${report.created} skipped=${report.skipped}`, null);
    for (const i of report.items) console.log(`${i.action}\t${i.slug}\t${i.status}\ttags=${i.tags}\tprojects=${i.projects}\tbrief=${i.brief_chars}`);
    if (flag('--verbose')) for (const i of report.items) console.log(`--- ${i.slug}\n${i.brief}`);
    console.log(JSON.stringify({ dry_run: report.dry_run, created: report.created, skipped: report.skipped }));
    db.close();
} catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
}

// Dry run check: build the record through the same cleaners inside a transaction that is rolled back.
function validateOnly(papers, db, input) {
    const rollback = new Error('rollback');
    try {
        db.transaction(() => { papers.create(db, input, 'import-script', { admin: true, source: 'import' }); throw rollback; })();
    } catch (err) {
        if (err !== rollback) throw err;
    }
}
