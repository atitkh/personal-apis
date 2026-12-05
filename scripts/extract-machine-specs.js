#!/usr/bin/env node
// Machines (stage 9): moves what the free-text notes of the device and network entities say into the machine fields (role, os, cpu,
// ram, gpu, storage), once. Dry run by default (writes nothing, prints per entity what was extracted and what stays unparsed);
// --apply writes, after a backup copy. Run inside the container so it uses the same database file as the server:
//   docker exec personal-hub node scripts/extract-machine-specs.js            (report only)
//   docker exec personal-hub node scripts/extract-machine-specs.js --apply
// Options: --apply, --partial (with --apply: fill what parsed even when some devices fail the gate; conflicts still refuse), --db <hub.db> (default: the server's file), --no-backup.
// APPLY ONLY IF every DEVICE entity yields a role and at least one spec and nothing conflicts (two different values for one field, or
// a value that differs from what the machine already holds). Otherwise it changes nothing and prints why. Never guesses: a field the notes
// do not state stays empty. The entity notes are never touched (they stay the entity's description; every earlier version is in the entity
// revisions). Idempotent: a second --apply changes nothing. Names are printed here (the operator's console); the audit row has counts only.
const db = require('../db');
const machines = require('../services/machines');
const specs = require('../services/machineSpecs');
const backup = require('../services/backup');
const audit = require('../services/audit');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const SHOW = specs.FIELDS;

// The plan for every device and network entity: what the notes give, what stays, what is refused.
function plan(conn) {
    const out = [];
    for (const e of conn.prepare("SELECT id, kind, name, notes FROM entities WHERE kind IN ('device', 'network') ORDER BY CASE kind WHEN 'device' THEN 0 ELSE 1 END, name COLLATE NOCASE").all()) {
        const m = machines.get(conn, e.id);
        const r = specs.parse(e.notes, { kind: e.kind });
        const set = {};
        const conflicts = [...r.conflicts.map((c) => `${c.field}: ${c.values.join(' | ')}`)];
        for (const f of SHOW) {
            if (!r.fields[f]) continue;
            if (m[f] != null && m[f] !== r.fields[f]) conflicts.push(`${f}: the machine already says "${m[f]}", the notes say "${r.fields[f]}"`);
            else if (m[f] == null) set[f] = r.fields[f];
        }
        const gate = e.kind !== 'device' || (Boolean(r.fields.role || m.role) && specs.SPECS.some((k) => r.fields[k] || m[k]));
        const missing = e.kind === 'device' ? [...(r.fields.role || m.role ? [] : ['role']), ...(specs.SPECS.some((k) => r.fields[k] || m[k]) ? [] : ['a spec (os, cpu, ram, gpu or storage)'])] : [];
        out.push({ id: e.id, kind: e.kind, name: e.name, extracted: r.fields, set, unparsed: r.unparsed, conflicts, gate, missing, machine_id: m.id });
    }
    return out;
}

async function main() {
    const conn = value('--db') ? db.open(value('--db')) : db.get();
    const apply = flag('--apply');
    const rows = plan(conn);
    console.log(`${apply ? 'APPLY' : 'DRY RUN'}  ${rows.length} device and network entities`);
    for (const r of rows) {
        const got = SHOW.filter((f) => r.extracted[f]).map((f) => `${f}=${JSON.stringify(r.extracted[f])}`);
        console.log(`\n${r.kind} ${r.id} ${r.name}`);
        console.log(`  extracted: ${got.length ? got.join('; ') : '(nothing)'}`);
        console.log(`  empty:     ${SHOW.filter((f) => !r.extracted[f]).join(', ') || '(none)'}`);
        for (const u of r.unparsed) console.log(`  unparsed:  ${u}`);
        for (const c of r.conflicts) console.log(`  CONFLICT:  ${c}`);
        if (r.kind === 'device') console.log(`  gate:      ${r.gate ? 'ok' : `FAILS, needs ${r.missing.join(' and ')}`}`);
    }
    const devices = rows.filter((r) => r.kind === 'device');
    const failing = devices.filter((r) => !r.gate);
    const conflicted = rows.filter((r) => r.conflicts.length);
    console.log(`\nsummary: ${devices.length} devices, ${devices.length - failing.length} pass the gate, ${failing.length} fail; ${conflicted.length} with conflicts; ${rows.filter((r) => Object.keys(r.set).length).length} entities would get fields`);
    if (failing.length) console.log(`  failing devices: ${failing.map((r) => `${r.name} (needs ${r.missing.join(' and ')})`).join('; ')}`);
    if (!apply) { console.log('dry run: nothing changed'); conn.close(); return; }
    if ((failing.length && !flag('--partial')) || conflicted.length) {
        console.log('NOT APPLIED: every device needs a role and one spec, with no conflicts. Nothing was changed.');
        conn.close();
        process.exitCode = 2;
        return;
    }
    if (!flag('--no-backup')) console.log(`backup: ${await backup.snapshotBeforeDelete(conn)}`);
    let changed = 0;
    let fields = 0;
    conn.transaction(() => {
        for (const r of rows) {
            if (!Object.keys(r.set).length) continue;
            const res = machines.update(conn, r.machine_id, { ...r.set, note: 'extracted from the entity notes' }, 'extract-machine-specs', { source: 'import', admin: true });
            if (res.status === 'updated') { changed++; fields += res.fields.length; }
        }
    })();
    if (changed) audit.record(conn, 'extract-machine-specs', 'machines_specs_extracted', { machines: changed, fields }, null);
    console.log(`applied: ${changed} machines, ${fields} fields; entity notes untouched`);
    conn.close();
}

main().catch((err) => { console.error('Error:', err.message); process.exit(1); });
