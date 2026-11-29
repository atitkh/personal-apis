process.env.HUB_DB_FILE = ':memory:';

// Spec extraction from entity notes (services/machineSpecs.js, scripts/extract-machine-specs.js). The fixtures are the live notes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const db = require('../db');
const specs = require('../services/machineSpecs');
const machines = require('../services/machines');
const entities = require('../services/entities');
const NOTES = require('./fixtures/machineNotes');

const note = (name) => NOTES.find((n) => n.name === name);
const parse = (name) => specs.parse(note(name).notes, { kind: note(name).kind });

describe('parser on the real note formats', () => {
    test('hardware sentence with a bracket list, then a role with a colon', () => {
        const r = parse('voltex-ubuntu');
        expect(r.fields).toEqual({ role: 'Main Docker host', os: 'Ubuntu 24.04', cpu: 'i5-6500', ram: '16 GB', gpu: null, storage: null });
        expect(r.conflicts).toEqual([]);
        expect(r.unparsed.join(' ')).toMatch(/OpenClaw gateway/);   // what it runs stays in the notes
        expect(r.unparsed.join(' ')).toMatch(/SSH is key-only/);
        expect(specs.complete(r)).toBe(true);
    });

    test('Xeon with ECC RAM and a GPU, Ubuntu Server; the planned upgrades are not a spec', () => {
        const r = parse('vortex-ubuntu');
        expect(r.fields).toEqual({ role: 'AI/GPU node', os: 'Ubuntu Server 26.04', cpu: 'Xeon E5-1603 v3', ram: '8 GB ECC', gpu: 'RTX 3060 12 GB', storage: null });
        expect(r.unparsed.join(' ')).toMatch(/Planned upgrades/);
    });

    test('OS before the bracket list, no role sentence: the role stays empty', () => {
        const r = parse('ATIT-PC');
        expect(r.fields).toEqual({ role: null, os: 'Windows', cpu: 'i9-10980HK', ram: '32 GB', gpu: 'RTX 2080 Super 8 GB', storage: null });
        expect(specs.complete(r)).toBe(false);
    });

    test('storage from a "ZFS pools:" sentence; role cut at the colon', () => {
        const r = parse('TrueNAS');
        expect(r.fields).toMatchObject({ role: 'Shares NFS to the Ubuntu hosts', cpu: 'i5-8500T', ram: '32 GB', storage: 'ZFS pools: vault (about 11 TB) and mini (about 1 TB)', os: null });
        expect(specs.complete(r)).toBe(true);
    });

    test('"running Armbian" gives the OS, role cut at the semicolon, the added-date is noise', () => {
        const r = parse('Orange Pi 4 Pro');
        expect(r.fields).toMatchObject({ role: 'Test box and backup voice server', os: 'Armbian', cpu: 'Allwinner A733' });
        expect(r.unparsed).toEqual(expect.arrayContaining(['Added 2026-09-23']));
        expect(r.unparsed.join(' ')).toMatch(/hostname orangepizero3w/);
    });

    test('an unlabelled "8 GB / 256 GB" pair is not guessed', () => {
        const r = parse('MacBook Air M2');
        expect(r.fields).toEqual({ role: null, os: null, cpu: null, ram: null, gpu: null, storage: null });
        expect(r.unparsed).toEqual(expect.arrayContaining(['(8 GB / 256 GB)']));
    });

    test('a bare OS sentence and the tailnet line', () => {
        expect(parse('EAC-ST-23').fields).toMatchObject({ os: 'Windows', role: null });
        expect(parse('ipad').fields).toMatchObject({ os: 'iOS', role: null });
        expect(parse('ipad').unparsed).toEqual(['On the tailnet as ipad']);
    });

    test('a server described in words: the first sentence is the role, no specs invented', () => {
        const r = parse('Bizon GPU box');
        expect(r.fields).toMatchObject({ role: "The EAC Lab's shared GPU server", cpu: null, gpu: null });
        expect(specs.complete(r)).toBe(false);
        expect(parse('Meta Quest 3').fields.role).toBe('Used for XR work and as a VorteX Axis client');
    });

    test('networks: role only, cut before the semicolon', () => {
        expect(parse('GitHub Pages').fields.role).toBe("Static site hosting for Atit's projects under atitkh.github.io");
        expect(parse('Tailscale mesh').fields.role).toBe('The private mesh joining the home servers, laptops, phones and the Quest');
        expect(parse('Streamlit Community Cloud').fields.os).toBeNull();
    });

    test('two different values for one field are a conflict and fill nothing', () => {
        const r = specs.parse('Device. Box (i5-6500, i7-7700, 16 GB), Ubuntu 24.04. Main host.', { kind: 'device' });
        expect(r.conflicts).toEqual([{ field: 'cpu', values: ['i5-6500', 'i7-7700'] }]);
        expect(r.fields.cpu).toBeNull();
        expect(r.fields.ram).toBe('16 GB');
        expect(specs.complete(r)).toBe(false);
        const two = specs.parse('Device. Box, Ubuntu 24.04 (16 GB). Windows. Main host.', { kind: 'device' });
        expect(two.fields.role).toBe('Main host');
        expect(two.conflicts).toEqual([{ field: 'os', values: ['Ubuntu 24.04', 'Windows'] }]);
        expect(specs.parse('', {}).fields.role).toBeNull();
        expect(specs.parse(null, {}).conflicts).toEqual([]);
    });
});

describe('the script', () => {
    const run = (file, ...extra) => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'extract-machine-specs.js'), '--db', file, ...extra], { encoding: 'utf8', env: { ...process.env, HUB_DB_FILE: file } });
    const seed = (names) => {
        const file = path.join(os.tmpdir(), `pa9-spec-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
        const conn = db.open(file);
        for (const n of NOTES.filter((x) => names.includes(x.name))) entities.create(conn, { kind: n.kind, name: n.name, notes: n.notes }, 'test');
        conn.close();
        return file;
    };
    const cleanup = (file) => { for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.unlinkSync(f); } catch (e) { /* none */ } } };
    const read = (file, fn) => { const c = db.open(file); try { return fn(c); } finally { c.close(); } };

    test('the full live set: dry run reports every entity and the failing devices; --apply refuses and changes nothing', () => {
        const file = seed(NOTES.map((n) => n.name));
        const before = read(file, (c) => JSON.stringify(c.prepare('SELECT * FROM machines ORDER BY id').all()));
        const dry = run(file);
        expect(dry.status).toBe(0);
        expect(dry.stdout).toMatch(/DRY RUN {2}18 device and network entities/);
        expect(dry.stdout).toMatch(/device \d+ voltex-ubuntu\n {2}extracted: role="Main Docker host"; os="Ubuntu 24.04"; cpu="i5-6500"; ram="16 GB"/);
        expect(dry.stdout).toMatch(/summary: 14 devices, 4 pass the gate, 10 fail;/);
        expect(dry.stdout).toMatch(/dry run: nothing changed/);
        const applied = run(file, '--apply');
        expect(applied.status).toBe(2);
        expect(applied.stdout).toMatch(/NOT APPLIED/);
        expect(read(file, (c) => JSON.stringify(c.prepare('SELECT * FROM machines ORDER BY id').all()))).toBe(before);
        expect(read(file, (c) => c.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'machines_specs_extracted'").get().n)).toBe(0);
        cleanup(file);
    });

    test('a set where every device passes: --apply fills the fields, leaves the notes, writes an import revision, is idempotent', () => {
        const names = ['voltex-ubuntu', 'vortex-ubuntu', 'TrueNAS', 'Orange Pi 4 Pro', 'Tailscale mesh'];
        const file = seed(names);
        const notesBefore = read(file, (c) => JSON.stringify(c.prepare('SELECT id, notes, current_rev FROM entities ORDER BY id').all()));
        const dry = run(file);
        expect(dry.stdout).toMatch(/summary: 4 devices, 4 pass the gate, 0 fail; 0 with conflicts; 5 entities would get fields/);
        const a = run(file, '--apply', '--no-backup');
        expect(a.status).toBe(0);
        expect(a.stdout).toMatch(/applied: 5 machines, 17 fields; entity notes untouched/);
        read(file, (c) => {
            expect(machines.get(c, 'voltex-ubuntu')).toMatchObject({ role: 'Main Docker host', os: 'Ubuntu 24.04', cpu: 'i5-6500', ram: '16 GB', gpu: null, rev: 2 });
            expect(machines.get(c, 'TrueNAS').storage).toMatch(/^ZFS pools/);
            expect(machines.history(c, 'voltex-ubuntu')[0]).toMatchObject({ rev: 2, source: 'import', actor: 'extract-machine-specs' });
            expect(JSON.stringify(c.prepare('SELECT id, notes, current_rev FROM entities ORDER BY id').all())).toBe(notesBefore);
            const au = c.prepare("SELECT detail FROM audit_log WHERE action = 'machines_specs_extracted'").all();
            expect(au.map((x) => JSON.parse(x.detail))).toEqual([{ machines: 5, fields: 17 }]);
        });
        const again = run(file, '--apply', '--no-backup');
        expect(again.stdout).toMatch(/applied: 0 machines, 0 fields/);
        cleanup(file);
    });

    test('a machine that already says something different is a conflict: nothing is applied', () => {
        const file = seed(['voltex-ubuntu']);
        read(file, (c) => machines.update(c, 'voltex-ubuntu', { cpu: 'i7-9999' }, 'test'));
        const out = run(file, '--apply', '--no-backup');
        expect(out.status).toBe(2);
        expect(out.stdout).toMatch(/CONFLICT: {2}cpu: the machine already says "i7-9999"/);
        expect(read(file, (c) => machines.get(c, 'voltex-ubuntu').role)).toBeNull();
        cleanup(file);
    });
});
