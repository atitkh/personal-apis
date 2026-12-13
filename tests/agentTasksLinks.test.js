// Agent tasks as records: they can be linked, found by search and are described without their brief or log.
process.env.HUB_DB_FILE = ':memory:';
const db = require('../db');
const links = require('../services/links');
const search = require('../services/search');
const embeddings = require('../services/embeddings');
const tasks = require('../services/agentTasks');
const notes = require('../services/notes');

let task;
let note;
beforeAll(() => {
    task = tasks.create(db.get(), { title: 'Polish the wardrobe photo grid', brief: 'Zebra-striped secret brief text' }, { name: 'admin', admin: true });
    tasks.create(db.get(), { title: 'Cancelled zebra job', brief: 'zebra' }, { name: 'admin', admin: true });
    tasks.cancel(db.get(), 2, 'no longer needed', { name: 'admin', admin: true });
    note = notes.create(db.get(), { title: 'Wardrobe thoughts', body: 'x' }, 'seed');
});

test('a task can be linked to a note and is described by title and status only', () => {
    const d = links.DESCRIBE.agent_tasks(db.get(), String(task.id));
    expect(d).toMatchObject({ title: 'Polish the wardrobe photo grid', kind: 'open' });
    expect(JSON.stringify(d)).not.toMatch(/Zebra|secret/);
    expect(links.DESCRIBE.agent_tasks(db.get(), '9999')).toBeFalsy();
    links.add(db.get(), { from: { domain: 'agent_tasks', id: String(task.id) }, to: { domain: 'notes', id: String(note.id) }, rel: 'about' }, 'seed');
    const rel = links.listFor(db.get(), 'agent_tasks', String(task.id));
    expect(rel.links.map((l) => l.other.domain)).toEqual(['notes']);
});

test('search finds a task by its title or brief but not a cancelled one', () => {
    const r = search.search(db.get(), 'wardrobe photo');
    const group = r.groups.find((g) => g.domain === 'agent_tasks');
    expect(group.results.map((x) => x.title)).toContain('Polish the wardrobe photo grid');
    const z = search.search(db.get(), 'zebra').groups.find((g) => g.domain === 'agent_tasks');
    expect(z.results.map((x) => x.title)).toEqual(['Polish the wardrobe photo grid']);
});

test('semantic search indexes tasks without the cancelled ones', () => {
    const rows = embeddings.SOURCES.agent_tasks(db.get());
    expect(rows.map((r) => r.title)).toEqual(['Polish the wardrobe photo grid']);
});
