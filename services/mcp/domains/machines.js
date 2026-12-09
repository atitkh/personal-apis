// MCP tool for the machines domain: what each of Atit's devices and networks is (role, OS, CPU, RAM, GPU, storage, site, owner, access
// notes), which projects live or run on it, and whether Tailscale says it is online. Reuses services/machines.js, so validation and
// revisions behave exactly as through /hub/machines. Agents may read (list, get, hosts, locate) and, in write mode with
// machines:agent-write, add a machine and edit it (name, aliases, kind, description and the fields). Machines are their own domain
// (migration 040; before that a device or network entity, which had the same id). Agents cannot delete a machine and never see a
// network address. The audit row (mcp_call) never holds arguments or results.
const machines = require('../../machines');
const { ToolError } = require('../util');

const LIST_MAX = 100;
const FIELDS = machines.FIELDS;

module.exports = {
    domain: 'machines',
    readScope: 'machines:read',
    // Roles, specs and access notes are free text written by people and agents, so results are marked as data.
    untrusted: true,
    description: "Atit's machines: every device and network he keeps, with its role, OS, CPU, RAM, GPU, storage, site (home, lab, cloud, portable), owner, access notes, "
        + 'whether Tailscale says it is online, and the projects that live or run on it. Any field may be empty: that means not stated, not missing. '
        + 'Use locate to find the machine for a name, hostname, spec, project, path or container, then get for everything about it.',
    actions: {
        list: { scope: 'machines:read', describe: `list: machines, devices first (optional kind = device or network, site = ${machines.SITES.join(', ')}, online = 1 or 0 (Tailscale state; machines it does not know match neither), q = part of a name, alias or field; limit 1-${LIST_MAX}). Rows are short: no access notes` },
        get: { scope: 'machines:read', describe: 'get: one machine by name or alias (name), or by id: every field, the description, online and last_seen (Tailscale), host_count' },
        hosts: { scope: 'machines:read', describe: 'hosts: the projects on one machine (name or alias, or id) with their paths and the deployment url, port and container; without a name, every machine with its project names. Computed from the projects, never stored' },
        locate: { scope: 'machines:read', describe: 'locate: where is it? A machine name or alias, a spec or role, a project, a path or a container fragment (q) -> matching machines, best first, with what matched and the projects on them' },
        add: { scope: 'machines:agent-write', write: true, describe: `add: a new machine: name and kind (device or network) required; optional aliases (up to 10), description and the fields ${FIELDS.join(', ')}. A name or alias another machine goes by is refused` },
        edit: { scope: 'machines:agent-write', write: true, describe: `edit: change one machine (name/alias or id; only what is sent changes, null or empty clears; optional note = why): new_name, aliases (replaces the list), kind, description, ${FIELDS.join(', ')}. site is one of ${machines.SITES.join(', ')}. vault_ref is the NAME of the vault item, never a secret; access_notes are plain text (secret-looking text is refused). Name, aliases and kind belong to the entity. Earlier versions are kept` },
    },

    input(z, actions) {
        const shape = {};
        const has = (...names) => names.some((n) => actions.includes(n));
        if (has('list')) {
            shape.kind = z.enum(machines.KINDS).optional().describe('list: only devices or only networks');
            shape.site = z.enum(machines.SITES).optional().describe('list: only this site');
            shape.online = z.number().int().min(0).max(1).optional().describe('list: 1 only machines Tailscale says are online, 0 only offline ones');
            shape.limit = z.number().int().min(1).max(LIST_MAX).optional().describe('list: how many');
        }
        if (has('list', 'locate')) shape.q = z.string().max(200).optional().describe('list: part of a name, alias or field; locate: a name, spec, project, path or container fragment');
        if (has('get', 'hosts', 'edit', 'add')) shape.name = z.string().max(120).optional().describe('get/hosts/edit: the machine name, an alias, its slug or its id; add: the new machine\'s name');
        if (has('get', 'hosts', 'edit')) {
            shape.id = z.number().int().min(1).optional().describe('get/hosts/edit: the machine id, instead of a name');
            shape.entity_id = z.number().int().min(1).optional().describe('get/hosts/edit: an old device or network entity id (the same number as the machine id)');
        }
        if (has('add', 'edit')) {
            shape.kind = z.enum(machines.KINDS).optional().describe(has('list') ? 'list: only devices or only networks; add/edit: device or network' : 'add/edit: device or network');
            shape.aliases = z.array(z.string().max(60)).max(10).nullable().optional().describe('add/edit: other names it goes by (edit replaces the list)');
            shape.description = z.string().max(machines.DESCRIPTION_MAX).nullable().optional().describe('add/edit: what it is, free text');
        }
        if (has('edit')) shape.new_name = z.string().max(120).optional().describe('edit: rename the machine');
        if (has('get')) shape.rev = z.number().int().min(1).optional().describe('get: show the fields as they were at this revision');
        if (has('edit', 'add')) {
            const str = (n, d) => z.string().max(n).nullable().optional().describe(d);
            for (const k of machines.SPEC_FIELDS) shape[k] = str(machines.LENGTHS[k], `edit: ${k}, one line`);
            shape.site = z.enum(machines.SITES).nullable().optional().describe(`edit: ${machines.SITES.join(', ')}; null clears`);
            shape.owner = str(machines.LENGTHS.owner, 'edit: who owns or looks after it');
            shape.access_notes = str(machines.LENGTHS.access_notes, 'edit: how to reach it (plain text; never a password, key or number)');
            shape.vault_ref = str(machines.LENGTHS.vault_ref, 'edit: the NAME of the Bitwarden item (never a password, number or key; those are refused)');
            shape.note = z.string().max(200).optional().describe('edit: why it changed');
        }
        return shape;
    },

    run(action, args, { db, key }) {
        const ref = () => {
            if (args.name) return args.name;
            if (args.id != null) return args.id;
            if (args.entity_id != null) return args.entity_id;
            throw new ToolError('bad_request', `The ${action} action needs a name (or an id).`);
        };
        const visible = () => require('../../briefing').visibleDomainsFor(db, key);
        switch (action) {
        case 'list': {
            const r = machines.list(db, { kind: args.kind, site: args.site, online: args.online, q: args.q, limit: args.limit || LIST_MAX });
            return { count: r.machines.length, total: r.total, machines: r.machines };
        }
        case 'get':
            return machines.get(db, ref(), { rev: args.rev });
        case 'hosts':
            return args.name || args.id != null || args.entity_id != null ? machines.hosts(db, ref()) : machines.hostsAll(db);
        case 'locate':
            if (!args.q) throw new ToolError('bad_request', 'The locate action needs q (a name, spec, project, path or container fragment).');
            return machines.locate(db, args.q);
        case 'add': {
            if (!args.name) throw new ToolError('bad_request', 'The add action needs a name.');
            const input = { name: args.name, kind: args.kind || 'device' };
            for (const k of ['aliases', 'description', ...FIELDS, 'note']) if (args[k] !== undefined && args[k] !== null) input[k] = args[k];
            return machines.create(db, input, key.name, { visible: visible() });
        }
        case 'edit': {
            const input = {};
            for (const k of ['aliases', 'kind', 'description', ...FIELDS, 'note']) if (args[k] !== undefined) input[k] = args[k];
            if (args.new_name !== undefined) input.name = args.new_name;
            return machines.update(db, ref(), input, key.name, { visible: visible() });
        }
        default:
            throw new ToolError('bad_action', `Unknown action "${action}".`);
        }
    },
};
