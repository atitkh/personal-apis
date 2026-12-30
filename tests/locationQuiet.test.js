process.env.HUB_DB_FILE = ':memory:';
process.env.ADMIN_KEY = 'location-quiet-test-admin-key-0123456789';

// When location points should have come and did not. Every position and time in this file is invented.
const express = require('express');
const request = require('supertest');
const db = require('../db');
const audit = require('../services/audit');
const briefing = require('../services/briefing');
const keys = require('../services/locationKeys');
const quiet = require('../services/locationQuiet');
const settings = require('../services/settings');

const conn = () => db.get();
const at = (t, day = 10) => Date.parse(`2026-11-${day}T${t}:00Z`);
const point = (source, t, lat, accuracy = 20) => conn().prepare('INSERT INTO location_points (source, at, lat, lon, accuracy) VALUES (?, ?, ?, -45, ?)').run(source, t, lat, accuracy);
const HOME = 12;
const AWAY = 12.05; // about 5 km
const ids = (now) => briefing.collect(conn(), { now: new Date(now) }).attention.filter((i) => i.domain === 'lifelog').map((i) => i.id);
let overland;

beforeEach(() => {
    for (const t of ['location_points', 'location_source_keys', 'location_forgotten', 'audit_log']) conn().prepare(`DELETE FROM ${t}`).run();
    overland = keys.create(conn(), { source: 'overland' });
    keys.create(conn(), { source: 'home-assistant' });
    conn().prepare("UPDATE location_source_keys SET created_at = '2026-11-01T00:00:00.000Z'").run();
    point('overland', at('08:00'), HOME);
});

test('a trip whose points stay on the phone is one case, and late points end it', () => {
    point('home-assistant', at('08:40'), AWAY);
    expect(ids(at('09:00'))).toEqual([]); // Overland still has time
    expect(ids(at('09:15'))).toEqual(['lifelog:quiet:overland']);
    point('home-assistant', at('10:00'), AWAY + 0.05);
    expect(ids(at('11:00'))).toEqual(['lifelog:quiet:overland']);
    const [item] = briefing.collect(conn(), { now: new Date(at('11:00')) }).attention;
    expect(item).toMatchObject({ severity: 'attention', text: expect.stringContaining('Send Now') });
    expect(JSON.stringify(item)).not.toMatch(/12\.|45/);
    point('overland', at('09:50'), AWAY);
    expect(ids(at('11:00'))).toEqual([]);
});

test('a night at home, rough points and older points give none', () => {
    point('home-assistant', at('07:00'), AWAY);
    point('home-assistant', at('23:00'), HOME + 0.001);
    point('home-assistant', at('23:30'), AWAY, 1000);
    expect(ids(at('07:00', 11))).toEqual([]);
});

test('not for a source that is paused, was paused at the time, or is revoked', () => {
    point('home-assistant', at('10:00'), AWAY);
    keys.setPaused(conn(), overland.id, true);
    expect(quiet.check(conn(), at('11:00')).overland).toBeNull();
    keys.setPaused(conn(), overland.id, false);
    expect(quiet.check(conn(), at('11:00')).overland).not.toBeNull();
    audit.record(conn(), 'admin', 'key_location_resumed', { id: overland.id, source: 'overland' });
    conn().prepare('UPDATE audit_log SET at = ?').run(new Date(at('10:30')).toISOString());
    expect(quiet.check(conn(), at('11:00')).overland).toBeNull();
    keys.revoke(conn(), overland.id);
    expect(quiet.check(conn(), at('20:00')).overland).toBeNull();
});

test('nothing from any source: after the hours of the setting, 0 is off', () => {
    expect(ids(at('07:00', 11))).toEqual([]);
    expect(ids(at('08:00', 11))).toEqual(['lifelog:quiet:all']);
    settings.set(conn(), 'locations.quiet_hours', 0);
    expect(ids(at('08:00', 12))).toEqual([]);
    settings.set(conn(), 'locations.quiet_hours', null);
});

test('refused calls are counted by status, those without a live token apart', async () => {
    quiet.clearFailures();
    const app = express().use('/hub/locations', require('../routes/hub/locations'));
    const send = (token, body) => request(app).post('/hub/locations/overland').set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/json').send(body);
    await send(overland.token, '{"locations":[]}').expect(200);
    await send(overland.token, '{"locations":').expect(400);
    await send(overland.token, '{}').expect(400);
    await send('loc_invented', '{}').expect(401);
    const list = quiet.failures();
    expect(list.map(({ source, status, count }) => [source, status, count]).sort()).toEqual([[null, 401, 1], ['overland', 400, 2]]);
    expect(Object.keys(list[0]).sort()).toEqual(['count', 'last_at', 'route', 'source', 'status']);
});
