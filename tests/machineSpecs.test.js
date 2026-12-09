process.env.HUB_DB_FILE = ':memory:';

// Spec extraction from entity notes (services/machineSpecs.js; the one-off import script was retired with the device entities in migration 040). The fixtures are the live notes.
const specs = require('../services/machineSpecs');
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
