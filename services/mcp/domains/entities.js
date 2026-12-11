// MCP tool for the entities domain: people, projects, organizations and topics that links point at. Reuses
// services/entities.js, so validation and revisions behave exactly as through /hub/entities. Agents may read (list,
// get, find) and, in write mode with entities:agent-write, add and edit. There is no way to delete or restore over MCP
// (a person does that at the dashboard). The audit row (mcp_call) never holds arguments or results.
const entities = require('../../entities');
const suggestions = require('../../entitySuggestions');
const links = require('../../links');
const nameIndex = require('../../nameIndex');
const briefing = require('../../briefing');
const { ToolError, changedSince, sinceShape } = require('../util');

const LIST_MAX = 100;

const clean = ({ created_at: _c, updated_by: _u, ...out }) => out;

module.exports = {
    domain: 'entities',
    readScope: 'entities:read',
    // Names, aliases and notes are free text written by people and agents, so results are marked as data.
    untrusted: true,
    description: "Atit's entities: the people, organizations, topics and services his records can point at (links). "
        + `Each has a kind (${entities.WRITABLE_KINDS.join(', ')}), a name, optional aliases (other names it goes by) and notes. `
        + 'Devices and networks are not entities: they are machines (the machines tool), and a project location or deployment host is one of them. '
        + 'Use find to turn a name such as "Mira" into an id, then get to see what is linked to it.',
    actions: {
        list: { scope: 'entities:read', describe: `list: entities by kind then name (optional kind, q = part of the name, an alias or the notes; limit 1-${LIST_MAX})` },
        get: { scope: 'entities:read', describe: 'get: one entity by id, with the records linked to it (only domains you can read)' },
        find: { scope: 'entities:read', describe: 'find: entities whose name or alias equals name (any case); use it to resolve a name to an id' },
        suggest: { scope: 'entities:suggest', write: true, describe: 'suggest: file a name that is not an entity yet for a person to review (name required; optional kind and a short example of where it was seen). A name that already is an entity or alias is not filed: the answer gives that entity. Agents cannot create entities from a suggestion' },
        add: { scope: 'entities:agent-write', write: true, describe: 'add: create an entity (kind and name required; aliases up to 10, notes up to 2000 characters). The same kind and name cannot exist twice' },
        edit: { scope: 'entities:agent-write', write: true, describe: 'edit: change an entity by id (any of kind, name, aliases, notes; null clears aliases or notes; optional note = why). Earlier versions are kept' },
    },

    input(z, actions) {
        const shape = {};
        if (actions.includes('list')) shape.since = sinceShape(z);
        const has = (...names) => names.some((n) => actions.includes(n));
        if (has('list', 'add', 'edit', 'find', 'suggest')) shape.kind = z.string().max(20).optional().describe(`${entities.WRITABLE_KINDS.join(', ')}`);
        if (has('list')) {
            shape.q = z.string().max(80).optional().describe('list: part of the name, an alias or the notes');
            shape.limit = z.number().int().min(1).max(LIST_MAX).optional().describe('list: how many');
        }
        if (has('get', 'edit')) shape.id = z.number().int().positive().optional().describe('get/edit: the entity id');
        if (has('suggest')) shape.example = z.string().max(200).optional().describe('suggest: a short note on where the name was seen (no record content)');
        if (has('find', 'add', 'edit', 'suggest')) shape.name = z.string().max(120).optional().describe('find: the name or alias to look for; add/edit: the entity name');
        if (has('add', 'edit')) {
            shape.aliases = z.array(z.string().max(60)).max(10).nullable().optional().describe('add/edit: other names it goes by');
            shape.notes = z.string().max(2000).nullable().optional().describe('add/edit: notes');
            shape.note = z.string().max(200).optional().describe('edit: why it changed');
        }
        return shape;
    },

    run(action, args, { db, key }) {
        const need = (v, what) => { if (v == null || v === '') throw new ToolError('bad_request', `The ${action} action needs ${what}.`); return v; };
        switch (action) {
        case 'list': {
            const r = entities.list(db, { kind: args.kind, q: args.q, limit: args.since ? LIST_MAX : args.limit || LIST_MAX });
            const c = changedSince(r.entities, args.since, args.limit || LIST_MAX);
            return { count: c.rows.length, total: c.total == null ? r.total : c.total, entities: c.rows.map(clean) };
        }
        case 'get': {
            // An old paper or project mirror id answers with the record it became and that record's links (migration 038).
            const moved = require('../../entityRedirects').target(db, need(args.id, 'an id'));
            if (moved) {
                const visible = briefing.visibleDomainsFor(db, key);
                if (visible && !visible.includes(moved.domain)) { // not found, without saying where it went
                    const { HubError } = require('../../errors');
                    throw new HubError(404, 'not_found', `There is no entity ${String(args.id).slice(0, 20)}.`);
                }
                return { moved_to: moved, note: `Entity ${args.id} is now the record ${moved.domain}:${moved.id}; use that tool.`, ...links.listFor(db, moved.domain, moved.id, { visible }) };
            }
            const e = entities.get(db, need(args.id, 'an id'));
            return { ...clean(e), ...links.listFor(db, 'entities', String(e.id), { visible: briefing.visibleDomainsFor(db, key) }) };
        }
        case 'find': {
            const r = entities.find(db, need(args.name, 'a name'), { kind: args.kind });
            // `matches` adds the records that go by the name (a mirrored entity shows as its record), within what the key reads.
            const visible = briefing.visibleDomainsFor(db, key);
            const matches = nameIndex.resolve(db, args.name, { visible, kinds: args.kind ? [args.kind] : null })
                .map((m) => ({ domain: m.domain, id: m.id, name: m.title || m.name, kind: m.kindLabel, ...(m.entityMatched ? { entity_id: Number(m.entityId) } : {}) }));
            return { count: r.count, entities: r.entities.map(clean), matches };
        }
        case 'suggest': {
            need(args.name, 'a name');
            const r = suggestions.suggest(db, { name: args.name, kind: args.kind, example: args.example }, key.name);
            return r.suggestion ? { status: r.status, suggestion: { id: r.suggestion.id, status: r.suggestion.status, count: r.suggestion.count } } : r;
        }
        case 'add': {
            need(args.kind, 'a kind');
            need(args.name, 'a name');
            const input = { kind: args.kind, name: args.name };
            if (args.aliases !== undefined) input.aliases = args.aliases;
            if (args.notes !== undefined) input.notes = args.notes;
            return entities.create(db, input, key.name);
        }
        case 'edit': {
            const input = {};
            for (const k of ['kind', 'name', 'aliases', 'notes', 'note']) if (args[k] !== undefined) input[k] = args[k];
            return entities.update(db, need(args.id, 'an id'), input, key.name);
        }
        default:
            throw new ToolError('bad_action', `Unknown action "${action}".`);
        }
    },
};
