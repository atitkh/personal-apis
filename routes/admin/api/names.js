// Dashboard only, read-only: values to suggest while typing, and the stored names that match no entity.
const names = require('../../../services/names');
const { HubError } = require('../../../services/errors');
const { adminHandler } = require('../../lib/handle');

const CAP = 200;
const SOURCES = {
    paper_tags: 'SELECT j.value AS v FROM papers, json_each(papers.tags) j',
    paper_venues: 'SELECT venue AS v FROM papers',
    note_tags: 'SELECT j.value AS v FROM notes, json_each(notes.tags) j WHERE notes.removed_at IS NULL',
    places: 'SELECT label AS v FROM places UNION ALL SELECT place AS v FROM lifelog_episodes',
};

module.exports = (api) => {
    const handle = adminHandler(HubError, 'Admin names error:');

    api.get('/suggest', handle((req, res, conn) => {
        const field = String(req.query.field || '');
        if (!Object.prototype.hasOwnProperty.call(SOURCES, field)) throw new HubError(400, 'bad_field', `field must be one of: ${Object.keys(SOURCES).join(', ')}.`);
        const rows = conn.prepare(`SELECT MIN(v) AS v FROM (${SOURCES[field]}) WHERE v IS NOT NULL AND trim(v) != ''
            GROUP BY v COLLATE NOCASE ORDER BY v COLLATE NOCASE LIMIT ${CAP + 1}`).all();
        res.json({ field, values: rows.slice(0, CAP).map((r) => r.v), truncated: rows.length > CAP });
    }));

    api.get('/names/unmatched', handle((req, res, conn) => {
        const items = names.unmatched(conn);
        res.json({ count: items.length, items });
    }));
};
