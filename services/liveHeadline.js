// What an agent without a claimed task is doing, in a few words, for the live screens. Works on the events of services/liveFeed.js, from which
// everything the screen may not show is already gone; REC (which record it was) stays on the server.
const REC = Symbol('record');
const THING = Symbol('thing'); // the same for everything that can be touched, connected tools included
// What a call was about: a record, or the named item of a connected tool (a pull request)
const itemOf = (e) => e[REC] || (e.area === 'connector' && !e.tool && e.title ? e[THING] : null);

const ANY_TOOL = 'a connected tool'; // what a tool is called on a screen without titles
const LATEST = 12; // the headline is about the last things it did, not the whole hour
const TOOL_MS = 60 * 1000; // a connected tool stays the headline this long after its last use, so that it does not flicker
const COUNTS = { projects: ['project', 'projects'], papers: ['paper', 'papers'], machines: ['machine', 'machines'], agent_tasks: ['task', 'tasks'], portfolio: ['portfolio entry', 'portfolio entries'], deadlines: ['deadline', 'deadlines'], trips: ['trip', 'trips'], flights: ['flight', 'flights'], places: ['place', 'places'], lifelog: ['lifelog entry', 'lifelog entries'], preferences: ['preference', 'preferences'], wardrobe: ['wardrobe item', 'wardrobe items'], vehicles: ['vehicle', 'vehicles'], entities: ['person or thing', 'people and things'], notes: ['note', 'notes'], digests: ['digest', 'digests'] };
const NAME_MAX = 44;

const short = (s) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1).trimEnd()}…` : s);
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// own: the events of this stretch of work, oldest first, at least one.
function headline(own) {
    const last = own[own.length - 1];
    const tool = [...own].reverse().find((e) => e.area === 'connector' && !itemOf(e));
    const named = own.slice(-LATEST).some((e) => e.area === 'connector' && itemOf(e)); // says more than the name of the tool
    const sub = summary(own);
    const using = tool && (tool.what === ANY_TOOL ? `Using ${ANY_TOOL}` : `Working in ${tool.what}`);
    if (tool && !named && last.at - tool.at <= TOOL_MS) return { title: using, sub: sub === upper(tool.what) ? '' : sub };

    const recent = own.slice(-LATEST).filter((e) => e.area !== 'connector' || itemOf(e));
    const seen = recent.filter((e) => e.area !== 'personal');
    if (!seen.length) return { title: recent.length ? 'On something personal' : using, sub };

    // The records it touched, the most important first: a change counts for more than a read, and the later one wins a draw
    const records = new Map();
    let weight = 0;
    seen.forEach((e, i) => {
        const item = itemOf(e);
        if (!item) return;
        const r = records.get(item) || { area: e.area, weight: 0, change: false };
        Object.assign(r, { title: e.title, last: i, weight: r.weight + (e.change ? 3 : 1), change: r.change || e.change });
        records.set(item, r);
        weight += e.change ? 3 : 1;
    });
    const top = [...records.values()].sort((a, b) => b.weight - a.weight || b.last - a.last);
    if (!top.length) {
        if (seen.some((e) => e.change)) return { title: 'Working in the hub', sub };
        if (seen.every((e) => e.verb === 'Searched')) return { title: 'Looking something up', sub };
        const lists = [...new Set(seen.filter((e) => e.area !== 'hub').map((e) => e.what))];
        return { title: lists.length === 1 ? `Looking through ${lists[0]}` : 'Looking around the hub', sub };
    }
    const name = (r) => (r.title ? short(r.title) : `a ${(COUNTS[r.area] || ['record'])[0]}`);
    if (top.length === 1 || top[0].weight * 2 > weight) return { title: `${top[0].change ? 'Working on' : 'Reading'} ${name(top[0])}`, sub };
    if (top.every((r) => r.area === top[0].area) && COUNTS[top[0].area]) return { title: `Going through ${top.length} ${COUNTS[top[0].area][1]}`, sub: top[0].title ? top.slice(0, 3).map((r) => short(r.title || '')).filter(Boolean).join(', ') : '' };
    // A mix: what it changed says more than what it looked up for that
    const changed = top.find((r) => r.change);
    if (changed) return { title: `Working on ${name(changed)}`, sub };
    if (!top[0].title || !top[1].title) return { title: 'Working on several things', sub };
    return { title: top.length === 2 ? `${name(top[0])} and ${name(top[1])}` : `${name(top[0])}, ${name(top[1])} and ${top.length - 2} more`, sub };
}

// "3 projects, 1 paper, Gitea"
function summary(own) {
    const areas = new Map();
    const tools = new Set();
    for (const e of own) {
        if (e.area === 'connector') tools.add(e.what);
        else if (e[REC] && COUNTS[e.area]) areas.set(e.area, (areas.get(e.area) || new Set()).add(e[REC]));
    }
    const parts = [...areas].map(([area, set]) => `${set.size} ${COUNTS[area][set.size === 1 ? 0 : 1]}`);
    if (own.some((e) => e.area === 'personal')) parts.push('something personal');
    return upper([...parts, ...tools].join(', '));
}

// "pull request write" -> "Changing pull request", "get file contents" -> "Reading file contents"
const DOING = { read: 'Reading', get: 'Reading', fetch: 'Reading', view: 'Reading', list: 'Listing', search: 'Searching', find: 'Searching', write: 'Changing', update: 'Changing', edit: 'Changing', set: 'Changing', create: 'Adding', add: 'Adding', delete: 'Removing', remove: 'Removing', run: 'Running', render: 'Rendering', export: 'Exporting' };
function doing(how) {
    const words = how.split(' ');
    if (words.length > 1 && DOING[words[words.length - 1]] && /^(read|write)$/.test(words[words.length - 1])) return `${DOING[words.pop()]} ${words.join(' ')}`;
    if (DOING[words[0]]) return [DOING[words.shift()], ...words].join(' ');
    return upper(how);
}
// The connected tool in use at this moment, for a line of its own on the tile. Nothing on a screen without titles: `how` is empty there.
function toolNow(own, now) {
    const e = [...own].reverse().find((x) => x.area === 'connector' && x.how);
    return e && now - e.at <= TOOL_MS ? { name: e.what, text: doing(e.how) } : null;
}

module.exports = { doing, toolNow, headline, REC, THING, ANY_TOOL };
