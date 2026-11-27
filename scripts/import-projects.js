#!/usr/bin/env node
// Import the portfolio file into the projects domain (idempotent, keyed by public_id; only reads atit.json and the md files).
// Run inside the container so it uses the same database file as the server:
//   docker exec personal-hub node scripts/import-projects.js --dry-run
//   docker exec personal-hub node scripts/import-projects.js
// Options: --dry-run (do everything, then roll back), --file <atit.json>, --md-dir <folder>, --db <hub.db>.
const db = require('../db');
const projects = require('../services/projects');
const { importPortfolio, auditDetail } = require('../services/projectsImport');
const audit = require('../services/audit');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

try {
    const conn = value('--db') ? db.open(value('--db')) : db.get();
    const report = importPortfolio(conn, { file: value('--file') || projects.ATIT_JSON, mdDir: value('--md-dir'), dryRun: flag('--dry-run'), actor: 'import-script' });
    if (!report.dry_run && report.imported > 0) audit.record(conn, 'import-script', 'projects_imported', auditDetail(report), null);
    const { items, ...counts } = report;
    console.log(JSON.stringify(counts, null, 2));
    if (flag('--verbose')) for (const i of items) console.log(`${i.action}\t${i.public_id}\t${i.slug || ''}\t${i.title || ''}`);
    conn.close();
} catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
}
