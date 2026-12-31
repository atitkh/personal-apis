// What API key scopes mean, in plain words. Shared by the Keys view (chips, drawer, scope picker) and Agent
// access. A scope is `domain:action`, `domain:*` (the whole domain) or `*` (everything). Scopes not listed
// here still work; they are described generically.
const chip = () => null; const domainHue = () => 'neutral';

export const CATALOGUE = [
    {
        domain: 'overview',
        title: 'Overview',
        scopes: [
            { scope: 'overview:read', label: 'Read', text: 'Use the hub overview tool: what the hub holds that this key can reach (domains, record counts, allowed actions) and a short brief of the latest digests. Leave it off for an agent that does not need it.' },
        ],
    },
    {
        domain: 'links',
        title: 'Links',
        scopes: [
            { scope: 'links:read', label: 'Read', text: 'See which records are linked to a record (a preference for a trip, a deadline for a flight), through the agent endpoint and /hub. Links to domains the key cannot read are only counted.' },
            { scope: 'links:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add and take away links between records of domains it can read. The records themselves never change.', write: true },
            { scope: 'links:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and remove links through the /hub REST API.', write: true },
        ],
    },
    {
        domain: 'search',
        title: 'Search',
        scopes: [
            { scope: 'search:read', label: 'Read', text: 'Use the hub search tool and GET /hub/search: look words up across the domains the key can read. Results are short snippets with ids; the key still needs each domain\'s own read scope to see anything from it.' },
        ],
    },
    {
        domain: 'briefing',
        title: 'Briefing',
        scopes: [
            { scope: 'briefing:read', label: 'Read', text: 'Use the hub briefing tool and GET /hub/briefing: what needs attention now and what is coming up, from the domains the key can read. Turn it off for an agent that already gets these changes through a webhook.' },
        ],
    },
    {
        domain: 'digests',
        title: 'Digests',
        scopes: [
            { scope: 'digests:read', label: 'Read', text: 'Read daily and weekly digests and search their text, through the agent endpoint and /hub.' },
            { scope: 'digests:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Correct the text of an existing digest through the agent endpoint. Every earlier version is kept.', write: true },
            { scope: 'digests:publish', label: 'Publish', text: 'Store new generated digests through the agent endpoint, as the nightly job does.', write: true },
            { scope: 'digests:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Create, edit and restore digests through the /hub REST API (the nightly job uses this).', write: true },
        ],
    },
    {
        domain: 'portfolio',
        title: 'Portfolio',
        scopes: [
            { scope: 'portfolio:read', label: 'Read', text: 'Read portfolio projects through the agent endpoint. The public site needs no key.' },
        ],
    },
    {
        domain: 'places',
        title: 'Places',
        scopes: [
            { scope: 'places:read', label: 'Read', text: 'Read your places and their rules (these include your home address) and ask which place a location is, through the agent endpoint and /hub.' },
            { scope: 'places:suggest', label: 'Suggest', text: 'File a street that no place claims yet into the "needs a name" queue, through the agent endpoint (write mode) and /hub. It cannot change any place.', write: true },
            { scope: 'places:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add new places and change existing ones (name, kind, notes and rules) through the agent endpoint. Every earlier version is kept; deleting, restoring and naming the queue stay with you.', write: true },
            { scope: 'places:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Create, edit, restore and delete places, and accept or dismiss suggestions, through the /hub REST API. It does not let an agent edit through the agent endpoint.', write: true },
        ],
    },
    {
        domain: 'flights',
        title: 'Flights',
        scopes: [
            { scope: 'flights:read', label: 'Read', text: 'Read your flights (booking references included), trips, upcoming flights and the Passport stats through /hub.' },
            { scope: 'flights:suggest', label: 'Suggest', text: 'File a found flight (from email, the calendar or an agent) into the review queue, through the agent endpoint (write mode) and /hub. It cannot change any flight; accepting and dismissing stay with you.', write: true },
            { scope: 'flights:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add flights, change existing ones and ask the data sources for fresh flight data (refresh) through the agent endpoint. Every earlier version is kept; restoring and the review queue stay with you.', write: true },
            { scope: 'flights:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change flights and trips, restore older versions, change the flights settings and data sources, and ask the data sources for fresh flight data (refresh), through the /hub REST API. Needs Read as well.', write: true },
            { scope: 'flights:observe', label: 'Observe', text: 'Report what a data source read about a flight (gate, terminal, times, delay from status mails) through /hub; the hub merges it unless you locked that field. Needs Read as well. It cannot change anything else.', write: true },
        ],
    },
    {
        domain: 'deadlines',
        title: 'Deadlines',
        scopes: [
            { scope: 'deadlines:read', label: 'Read', text: 'Read your deadlines (documents, insurance, licences, subscriptions, bills and tasks) with days left, through the agent endpoint and /hub. Reference numbers are private: /hub answers one item with its number, and agents never see it unless they ask for one item and have this scope.' },
            { scope: 'deadlines:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add deadlines, change them, mark them done (a repeating one moves to its next date) and end them, through the agent endpoint. It does not let an agent restore older versions. It needs Read as well to see anything.', write: true },
            { scope: 'deadlines:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change deadlines, mark them done or ended, and restore older versions, through the /hub REST API. It does not let an agent edit through the agent endpoint; that is Edit. It needs Read as well, because the answer is the deadline.', write: true },
        ],
    },
    {
        domain: 'trips',
        title: 'Trips',
        scopes: [
            { scope: 'trips:read', label: 'Read', text: 'Read your trips (where, when, what kind, days to go) with their flights, deadlines and items, and the suggested trips made from flights with no trip, through /hub and the agent endpoint. Booking references, deadline reference numbers and amounts are never part of a trip; item references only when asked for.' },
            { scope: 'trips:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add trips, change them, link or unlink flights and add, change or remove trip items, through the agent endpoint. Restoring, deleting, and accepting or dismissing suggested trips stay with you (the dashboard only). It needs Read as well to see anything.', write: true },
            { scope: 'trips:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change trips, restore older versions, link or unlink flights and add, change or remove trip items, through the /hub REST API. Deleting a trip and accepting or dismissing suggested trips stay with you (the dashboard only). It needs Read as well, because the answer is the trip.', write: true },
        ],
    },
    {
        domain: 'preferences',
        title: 'Preferences',
        scopes: [
            { scope: 'preferences:read', label: 'Read', text: 'Read your preferences (seat, call hours, favourite airline, food and so on) through the agent endpoint and /hub. They are plain facts; passwords, numbers and keys are refused when stored.' },
            { scope: 'preferences:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent set preferences (create or change them by area and key) and unset them, through the agent endpoint. Unset hides a preference and keeps its history. It does not let an agent restore older versions. It needs Read as well to see anything.', write: true },
            { scope: 'preferences:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change preferences, unset them and restore older versions, through the /hub REST API. It does not let an agent edit through the agent endpoint; that is Edit. It needs Read as well, because the answer is the preference.', write: true },
        ],
    },
    {
        domain: 'notes',
        title: 'Notes',
        scopes: [
            { scope: 'notes:read', label: 'Read', text: 'Read your notes (title, kind, tags and the markdown text, with the records they link to) through the agent endpoint and /hub, and find them in search.' },
            { scope: 'notes:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add notes, append text to a note and change a note. Every earlier version is kept; it cannot delete or restore.' },
            { scope: 'notes:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change notes and restore older versions, through the /hub REST API. It cannot delete a note; that is done at the dashboard.' },
        ],
    },
    {
        domain: 'entities',
        title: 'Entities',
        scopes: [
            { scope: 'entities:read', label: 'Read', text: 'Read your entities (the people, projects, organizations and topics your records are linked to: name, other names, notes) through the agent endpoint and /hub, and look a name up.' },
            { scope: 'entities:suggest', label: 'Suggest', text: 'File a name that is not an entity yet into the review queue, through the agent endpoint (write mode) and /hub. It cannot create or change any entity; accepting and dismissing stays with you.', write: true },
            { scope: 'entities:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add entities and change them (name, aliases, notes), through the agent endpoint. Earlier versions are kept. It cannot delete or restore an entity. It needs Read as well to see anything.', write: true },
            { scope: 'entities:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change entities and restore older versions, through the /hub REST API. It cannot delete an entity; that is done at the dashboard. It needs Read as well, because the answer is the entity.', write: true },
        ],
    },
    {
        domain: 'projects',
        title: 'Projects',
        scopes: [
            { scope: 'projects:read', label: 'Read', text: 'Read your projects (status, next step, where the code lives per machine, repos, where it runs, run and test commands, working notes, and the public page text) through the agent endpoint and /hub, and look up where a project is. It cannot change whether a project is published.' },
            { scope: 'projects:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent add projects, change their private fields, status, next step and notes, and append notes. Public fields (title, summary, page, tech, links ...) only while a project is unpublished. It can never publish, unpublish or delete.' },
            { scope: 'projects:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change projects and restore older versions through the /hub REST API, with the same limits as the agent tool: no publish switch, no changes to the public fields of a published project, no delete (the dashboard does those).' },
        ],
    },
    {
        domain: 'machines',
        title: 'Machines',
        scopes: [
            { scope: 'machines:read', label: 'Read', text: 'Read your machines (role, operating system, CPU, RAM, GPU, storage, site, owner, access notes, and whether Tailscale says it is online) and which projects live or run on each, through the agent endpoint and /hub. It never shows network addresses.' },
            { scope: 'machines:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent change the fields of a machine. It cannot rename, add or delete one: machines follow their entity.' },
            { scope: 'machines:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Change the fields of a machine and restore older versions through the /hub REST API. It needs Read as well, because the answer is the machine. There is no delete.', write: true },
        ],
    },
    {
        domain: 'papers',
        title: 'Papers',
        note: 'Unpublished research: a key with "*" (everything) does not get it. Grant Papers: everything or the scopes below on purpose.',
        scopes: [
            { scope: 'papers:read', label: 'Read', text: 'Read your papers (status, venue, deadline, co-authors, brief, log, linked projects) and their files (the paper text, context, notes: tree, read, search, history, citation check) through the agent endpoint and /hub.' },
            { scope: 'papers:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent change a paper\'s facts and brief, add log entries, and edit, create, move, delete and restore paper files. Every file change is a git commit by the key, so nothing is lost. It cannot delete a paper or change its Overleaf link.', write: true },
            { scope: 'papers:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add and change papers and restore older versions through the /hub REST API. It needs Read as well. No file access and no delete (the dashboard deletes records).', write: true },
        ],
    },
    {
        domain: 'agent_tasks',
        title: 'Agent tasks',
        note: 'Work the agents propose and you approve. An agent claims only open tasks; approving, cancelling and assigning stay with you.',
        scopes: [
            { scope: 'agent_tasks:read', label: 'Read', text: 'List and read agent tasks (status, project, machine, claim, log) through the agent endpoint and /hub.' },
            { scope: 'agent_tasks:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). Lets an agent propose a task, claim an open one, note progress, block, release and finish a task it claimed. It cannot approve, cancel or assign.', write: true },
        ],
    },
    {
        domain: 'vehicles',
        title: 'Vehicles',
        note: 'The cars Atit keeps, with mileage, fill-ups and service records. The VIN is never sent to agents.',
        scopes: [
            { scope: 'vehicles:read', label: 'Read', text: 'List and read vehicles (including the license plate, shop specs and photo), fill-ups, service records, mileage and figures through the agent tool. The domain must also be switched on under Agents, Access.' },
            { scope: 'vehicles:agent-propose', label: 'Agent suggestions', text: 'Suggest through the agent tool: a new vehicle, a change to one, or fixing or deleting a log entry. You approve each one in the dashboard. Works while the domain is on Read only.' },
            { scope: 'vehicles:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write on the Overview board). Lets an agent add fill-ups, service records and odometer readings directly, and add or replace a vehicle photo.' },
        ],
    },
    {
        domain: 'screens',
        title: 'Live screens',
        note: 'The displays that show the live screen. An agent also needs "May show things" in Settings, Live screens.',
        scopes: [
            { scope: 'screens:read', label: 'Read', text: 'See the screens\' names and whether each is on.' },
            { scope: 'screens:show', label: 'Show things', text: 'Put a picture, outfit, trip, flight, list, project or deadlines on the screens, and take it down again. Live screens must also be Read and write under Agents, Access.' },
        ],
    },
    {
        domain: 'wardrobe',
        title: 'Wardrobe',
        note: 'The clothes Atit owns, his outfits and the days he wears them. Photos go only to keys with Read.',
        scopes: [
            { scope: 'wardrobe:read', label: 'Read', text: 'List and read wardrobe items and outfits (names, colours, notes, wear counts) and view item photos through the agent tool. The domain must also be switched on under Agents, Access.' },
            { scope: 'wardrobe:agent-propose', label: 'Agent suggestions', text: 'Suggest through the agent tool: a new item or outfit, changes to an item or an outfit, retiring or restoring an item, deleting an item or outfit, or logging a wear. You approve each on the Wardrobe page, Suggestions tab. Works even while the domain is on Read only, because a suggestion changes nothing until you approve it, and an agent can never approve its own. It needs Read as well to see anything.' },
            { scope: 'wardrobe:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write on the Overview board). Lets an agent file and edit items, retire and restore them, build and arrange outfits, log wears, and upload an item photo through a one-time link (the background is removed unless it asks otherwise). It cannot delete items or outfits; it can only suggest that.', write: true },
        ],
    },
    {
        domain: 'now',
        title: 'Now',
        note: 'What is true about you at this moment. A key with "*" (everything) gets Read, never Where.',
        scopes: [
            { scope: 'now:read', label: 'Read', text: 'Your local time and time zone, whether you are in a meeting and when the next one starts, probably asleep or up, and whether you are working with an agent. No place, no names, no titles.' },
            { scope: 'now:where', label: 'Where', text: 'All of Read, and where you are and since when (by the name of a saved place), your trip, the titles of meetings, and which agent and project you work with. Never positions, addresses or Wi-Fi names.' },
        ],
    },
    {
        domain: 'lifelog',
        title: 'Lifelog',
        note: 'The most private domain: a key with "*" (everything) does not get it. Grant Lifelog: everything or the scopes below on purpose.',
        scopes: [
            { scope: 'lifelog:push', label: 'Push', text: 'Add observations (what a camera, glasses, a sensor or a voice note saw or heard, as text) through POST /hub/lifelog/observations, only under the key\'s own name as the source. It cannot read anything back or change anything. Give this to capture devices and bridges.', write: true },
            { scope: 'lifelog:read', label: 'Read', text: 'Read the lifelog: days, episodes (meals, walks, sleep, places) and the raw observations, through /hub (and the agent endpoint once it has a lifelog tool).' },
            { scope: 'lifelog:agent-write', label: 'Agent write', text: 'Write through the agent tool (the domain must also be switched to Read and write under Agents, Access). There is no lifelog agent tool yet. Lets an agent add and change episodes, add observations and link them. Forgetting a time range stays with you (the dashboard only).', write: true },
            { scope: 'lifelog:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add, change and restore episodes, link observations to them, and push observations under any source name, through the /hub REST API. Forgetting a time range stays with you (the dashboard only). It needs Read as well, because the answer is the episode.', write: true },
        ],
    },
    {
        domain: 'health',
        title: 'Health',
        note: 'Private like the lifelog: a key with "*" (everything) does not get it. Grant it on purpose.',
        scopes: [
            { scope: 'health:read', label: 'Read', text: 'Read steps, distance, floors, heart rate, energy and what else the phone or a watch records, by day and by hour, through the agent endpoint. Nothing can be changed with it.' },
        ],
    },
    {
        domain: 'attendance',
        title: 'Attendance',
        scopes: [
            { scope: 'attendance:read', label: 'Read', text: 'Read Kerkar Creations attendance records.' },
            { scope: 'attendance:api-write', label: 'API write', text: 'Write through the API (jobs and scripts). Add attendance records.', write: true },
        ],
    },
];

const byScope = new Map(CATALOGUE.flatMap((d) => d.scopes.map((s) => [s.scope, { ...s, domain: d.domain, title: d.title }])));
const byDomain = new Map(CATALOGUE.map((d) => [d.domain, d]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// The old scope names (write, edit) still work as aliases; they are explained as their new names.
const OLD_NAMES = (scope) => scope.replace(/:write$/, ':api-write').replace(/:edit$/, ':agent-write');

// { scope, domain, title, label, text, write } for any scope string.
export function explain(scope) {
    if (scope === '*') {
        return { scope, domain: '*', title: 'Everything', label: 'Everything', text: 'Every domain and every action, including ones added later, except Lifelog, Health, Papers and Now: where, which must be granted on their own. Keep this for your own tools.', write: true };
    }
    const known = byScope.get(scope) || byScope.get(OLD_NAMES(scope));
    if (known) return known;
    const [domain, action] = scope.split(':');
    if (domain && domain.startsWith('mcp-')) {
        // A connector (MCP relay): the tools of another server, relayed by the hub. "*" never covers it.
        const name = domain.slice(4);
        const write = action === 'agent-write' || action === '*';
        const text = action === 'read' ? `Use the approved read tools of the connector "${name}" (another MCP server the hub relays). The connector must also be switched on.`
            : write ? `Use the approved tools of the connector "${name}" that can change things on that server. It needs Read as well, and the connector must be in Read and write mode. The hub cannot undo what that server does.`
                : `The ${action} action on the connector "${name}".`;
        return { scope, domain, title: `Connector ${name}`, label: action === '*' ? 'Everything' : cap((action || '').replace(/-/g, ' ')), text, write };
    }
    const d = byDomain.get(domain);
    const title = d ? d.title : cap(domain || scope);
    if (action === '*') {
        return { scope, domain, title, label: 'Everything', text: `Everything in ${title}, including actions added later.`, write: true };
    }
    return { scope, domain, title, label: cap((action || '').replace(/-/g, ' ')), text: `The ${action} action on ${title}.`, write: /write|edit|publish|delete/.test(action || '') };
}

const hueOf = (domain) => {
    if (domain === '*') return 'neutral';
    const i = CATALOGUE.findIndex((d) => d.domain === domain);
    return domainHue(domain, Math.max(i, 0));
};

// "Digests: read" as a chip in the domain's colour; the full explanation is in its tooltip.
export function scopeChip(scope) {
    const e = explain(scope);
    return chip(e.domain === '*' ? 'Everything' : `${e.title}: ${e.label.toLowerCase()}`, { hue: hueOf(e.domain), title: `${scope}. ${e.text}`, cls: e.write ? 'chip-write' : '' });
}

export { hueOf as scopeHue };
