// The dashboard side of the Tailscale sync: the pieces are wired in, server text goes in as text, no inline styles, the classes exist.
// (Parsing of the new module is covered by "every admin module parses" in admin.test.js.)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../routes/admin/public');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const ui = read('views/tailscaleUi.js');

describe('Tailscale dashboard pieces', () => {
    test('no innerHTML, no inline style attribute or property', () => {
        for (const f of ['views/tailscaleUi.js', 'views/projectsKit.js', 'views/settings.js', 'views/entities.js', 'views/projectsPage.js']) {
            expect(read(f)).not.toMatch(/innerHTML|style=|\.style\.|style:/);
        }
    });

    test('Settings > General has the Tailscale block, the state call and the suggestions panel', () => {
        const s = read('views/settings.js');
        expect(s).toContain("ctx.api('/entities/tailscale')");
        expect(s).toMatch(/tailscaleSection\(ctx, ts\)/);
        expect(s).toMatch(/suggestionsPanel\(ctx, ts/);
        for (const k of ['ts-sync', 'save-tailscale', 'ts-state', 'tailscale-section']) expect(ui).toContain(k);
        for (const name of ['tailscale_refresh_minutes', 'tailscale_stale_days', 'tailscale_offline_alert_hours', 'tailscale_socket']) expect(ui).toContain(name);
    });

    test('every API call names a real admin route', () => {
        const table = JSON.parse(read('../../../tests/__snapshots__/routes.json'));
        const routes = Array.isArray(table) ? table : table.routes || Object.values(table).flat();
        for (const r of ['GET /admin/api/entities/tailscale', 'POST /admin/api/entities/tailscale/sync', 'POST /admin/api/entities/tailscale/suggestions/:id/accept',
            'POST /admin/api/entities/tailscale/suggestions/:id/dismiss', 'PUT /admin/api/settings']) expect(routes).toContain(r);
        expect(ui).toContain('/entities/tailscale/sync');
        expect(ui).toMatch(/\/entities\/tailscale\/suggestions\/\$\{s\.id\}\/\$\{what\}/);
    });

    test('machine chips, the entity drawer and the picker show the dot; the Devices filter shows the suggestions', () => {
        const kit = read('views/projectsKit.js');
        expect(kit).toMatch(/tsDot\(online, seen\)/);
        expect(kit).toMatch(/m\.host_online/);
        expect(kit).toContain('(online)');
        const ent = read('views/entities.js');
        expect(ent).toContain("data-key': 'ts-detail'");
        expect(ent).not.toMatch(/kind === 'device' && tab === 'entities'/); // devices are machines (migration 040): no suggestions on Entities
        expect(read('views/projectsPage.js')).toContain("api('/entities/tailscale')");
    });

    test('the dot has three states with words, and the classes exist in the stylesheet', () => {
        expect(ui).toMatch(/is-on.*is-off.*is-unknown/s);
        const css = read('style.css');
        for (const c of ['.ts-dot.is-on', '.ts-dot.is-off', '.ts-sug']) expect(css).toContain(c);
        expect(ui).toMatch(/offline\$\{lastSeen/);
        expect(ui).toContain('Tailscale status unknown');
    });

    test('the activity page words the three new audit actions', () => {
        const a = read('views/activity.js');
        for (const k of ['machine_pruned', 'machine_suggestion_accepted', 'machine_suggestion_dismissed']) { expect(a).toContain(`case '${k}':`); expect(a).toContain(`${k}: 'entities'`); }
    });
});
