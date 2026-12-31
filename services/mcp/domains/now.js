// MCP tool `now` (services/now.js). One action; the level of the answer is a scope: now:read, or now:where for the place and the names too.
const now = require('../../now');

module.exports = {
    domain: 'now',
    readScope: 'now:read',
    untrusted: true, // titles of meetings are written by others
    description: 'What is true about Atit at this moment; needs no arguments. His local time, date and time zone; whether he is in a meeting (until when) and when the next one within 24 hours starts; '
        + 'probably asleep, up or unknown; whether he is working with an agent. Ask it before you bother him and instead of guessing his time zone. A key with now:where also gets where he is and since when, his trip, titles of meetings, and which agent and project. '
        + 'Each part has as_of and fresh: with fresh false, or state unknown, do not state it as a fact. A part that is missing is one this key may not see or that is switched off: ask Atit, do not guess.',
    actions: { get: { scope: 'now:read', describe: 'get: the answer (the default, so it can be left out)' } },
    defaultAction: 'get',
    levels: { where: 'now:where' },
    input: () => ({}),
    run: (action, args, { db, key }) => now.answer(db, now.levelOf(key.scopes)),
};
