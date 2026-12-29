process.env.HUB_DB_FILE = ':memory:';

// Activity rows name the record they are about, for the links on the page. Every name in this file is invented.
const db = require('../db');
const projects = require('../services/projects');
const papers = require('../services/papers');
const { attach } = require('../services/activityItems');
const digests = require('../services/digests');

const conn = () => db.get();
const item = (action, detail) => attach(conn(), [{ id: 1, at: 'x', actor: 'a', action, detail }])[0].item;
let project;
let paper;
let task;
let coat;
let outfit;
let trip;
let place;
let car;

beforeAll(() => {
    project = projects.create(conn(), { title: 'Quillfern Tools', status: 'active' }, 'seed');
    paper = papers.create(conn(), { title: 'Quillfern Paper' }, 'seed');
    const now = new Date().toISOString();
    const insert = (table, row) => {
        // Fill what the table insists on, so this test does not follow every new column
        const full = { ...row };
        for (const c of conn().prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value === null && !c.pk && !(c.name in full)) full[c.name] = /_at$/.test(c.name) ? now : c.type === 'INTEGER' ? 1 : 'x';
        const k = Object.keys(full);
        return Number(conn().prepare(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(full)).lastInsertRowid);
    };
    task = insert('agent_tasks', { title: 'Sort the ferns', status: 'open' });
    coat = insert('wardrobe_items', { name: 'Fern coat', status: 'active' });
    outfit = insert('wardrobe_outfits', { name: 'Fern walk' });
    trip = insert('trips', { title: 'Fern valley' });
    place = insert('places', { label: 'Fern house', kind: 'other' });
    car = insert('vehicles', { name: 'Fern van', status: 'active' });
});
afterAll(() => db.close());

test('an agent call names the record it was about', () => {
    expect(item('mcp_call', { tool: 'projects', action: 'get', ok: true, ref: { slug: project.slug } })).toMatchObject({ domain: 'projects', id: project.slug, title: 'Quillfern Tools' });
    expect(item('mcp_call', { tool: 'paper_files', action: 'read', ok: true, ref: { paper: paper.slug } })).toMatchObject({ domain: 'papers', id: paper.slug, title: 'Quillfern Paper' });
    expect(item('mcp_call', { tool: 'agent_tasks', action: 'get', ok: true, ref: { id: task } })).toMatchObject({ domain: 'agent_tasks', id: String(task), title: 'Sort the ferns' });
});

test('the id of a wardrobe call is an outfit or an item, by its action', () => {
    expect(item('mcp_call', { tool: 'wardrobe', action: 'view', ref: { id: coat } })).toMatchObject({ domain: 'wardrobe', title: 'Fern coat' });
    expect(item('mcp_call', { tool: 'wardrobe', action: 'collage', ref: { id: outfit } })).toMatchObject({ domain: 'outfit', title: 'Fern walk' });
});

test('a change made in the dashboard is found by number, one by an agent by slug', () => {
    const id = conn().prepare('SELECT id FROM projects WHERE slug = ?').get(project.slug).id;
    expect(item('project_updated', { id, rev: 2 })).toMatchObject({ domain: 'projects', id: project.slug });
    expect(item('project_logged', { id, slug: project.slug })).toMatchObject({ id: project.slug });
    expect(item('paper_file_edited', { slug: paper.slug, path: 'paper/main.tex' })).toMatchObject({ domain: 'papers', id: paper.slug });
});

test('no link for a deleted or unknown record, a deletion, or a call that names no one record', () => {
    expect(item('mcp_call', { tool: 'projects', action: 'get', ok: false, ref: { slug: 'never-was' } })).toBeUndefined();
    expect(item('project_deleted', { id: 1 })).toBeUndefined();
    expect(item('entity_suggestion_filed', { id: 1 })).toBeUndefined();
    expect(item('mcp_call', { tool: 'links', action: 'related', ref: { id: task } })).toBeUndefined();
    expect(item('mcp_call', { tool: 'projects', action: 'list', ok: true })).toBeUndefined();
    expect(item('mcp_call', { tool: 'gitea_issue_read', connector: 'gitea', ref: { id: task } })).toBeUndefined();
    expect(item('login', null)).toBeUndefined();
});

test('a link names both of its ends', () => {
    const [row] = attach(conn(), [{ id: 1, action: 'link_created', detail: { from: `projects:${project.slug}`, to: 'trips:999' } }]);
    expect(row.from).toMatchObject({ domain: 'projects', title: 'Quillfern Tools' });
    expect(row.to).toBeNull();
});

test('removing a part keeps the link to the record it belonged to', () => {
    expect(item('paper_file_deleted', { slug: paper.slug, path: 'paper/old.tex' })).toMatchObject({ domain: 'papers', id: paper.slug });
    expect(item('place_rule_removed', { id: place, rule_id: 4 })).toMatchObject({ domain: 'places', title: 'Fern house' });
    for (const action of ['trip_item_added', 'trip_item_updated', 'trip_item_removed']) expect(item(action, { id: trip, item_id: 77, title: 'Hotel' })).toMatchObject({ domain: 'trips', id: String(trip), title: 'Fern valley' });
    expect(item('wardrobe_photo_removed', { id: coat })).toMatchObject({ domain: 'wardrobe', title: 'Fern coat' });
    for (const action of ['vehicle_photo_removed', 'vehicle_model_removed', 'vehicle_log_deleted']) expect(item(action, { id: 99, vehicle_id: car })).toMatchObject({ domain: 'vehicles', title: 'Fern van' });
    for (const action of ['paper_deleted', 'place_deleted', 'trip_deleted', 'wardrobe_item_deleted']) expect(item(action, { id: 1 })).toBeUndefined();
});

test('a call about the flights of a trip names the trip', () => {
    expect(item('mcp_call', { tool: 'flights', action: 'list', ok: true, ref: { trip_id: trip } })).toMatchObject({ domain: 'trips', title: 'Fern valley' });
});

test('a call about one digest names it; looking through several does not', () => {
    digests.put(conn(), 'daily', '2026-11-08', { body: 'A day with ferns.', source: 'generated', actor: 'fern-bot' });
    const ref = { kind: 'daily', period: '2026-11-08' };
    expect(item('mcp_call', { tool: 'digests', action: 'get', ok: true, ref })).toMatchObject({ domain: 'digests', id: 'daily/2026-11-08', title: 'Daily digest 2026-11-08' });
    expect(item('mcp_call', { tool: 'digests', action: 'search', ok: true, ref })).toBeUndefined();
    expect(item('mcp_call', { tool: 'digests', action: 'get', ok: true, ref: { kind: 'daily', period: '2026-11-09' } })).toBeUndefined();
});

test('a call to a connected tool names the project of its repo and the task of its pull request', () => {
    const c = conn();
    c.prepare("INSERT INTO connectors (name, title, prefix, url, auth_kind, mode, item_inputs, created_at, updated_at, updated_by) VALUES ('forge', 'Forge', 'forge', 'https://x.invalid', 'none', 'write', ?, 'x', 'x', 'seed')")
        .run(JSON.stringify({ place: ['owner', 'repo'], numbers: [{ input: 'pull_number', label: 'PR' }, { input: 'run_id', label: 'Run' }] }));
    c.prepare('UPDATE projects SET repos = ? WHERE id = ?').run(JSON.stringify([{ url: 'https://x.invalid/Sam/Ferns', host: 'gitea', owner: 'Sam', name: 'Ferns' }]), project.id);
    c.prepare("INSERT INTO task_prs (task_id, repo, number, state, head, checked_at) VALUES (?, 'Sam/Ferns', 7, 'open', 'b', 'x')").run(task);
    const row = (ref, connector = 'forge') => attach(c, [{ id: 1, at: 'x', actor: 'a', action: 'mcp_call', detail: { tool: 'forge_read', connector, ok: true, ref } }])[0];
    expect(row({ place: 'sam/ferns', number: 7, input: 'pull_number' })).toMatchObject({ item: { domain: 'agent_tasks', id: String(task), title: 'PR #7, Quillfern Tools' }, about: { task } });
    expect(row({ place: 'sam/ferns', number: 8, input: 'gone_input' }).item).toEqual({ domain: 'projects', id: project.slug, title: '#8, Quillfern Tools' });
    expect(row({ place: 'sam/ferns', number: 7, input: 'run_id' }).item).toEqual({ domain: 'projects', id: project.slug, title: 'Run #7, Quillfern Tools' }); // not the pull request
    expect(row({ place: 'sam/ferns' }).item).toEqual({ domain: 'projects', id: project.slug, title: 'Quillfern Tools' });
    const far = row({ place: 'sam/moss', number: 7, input: 'pull_number' });
    expect(far.about).toMatchObject({ title: 'PR #7, sam/moss', project: null, task: null });
    expect(far.item).toBeUndefined();
    expect(row(undefined).about).toBeUndefined();
});
