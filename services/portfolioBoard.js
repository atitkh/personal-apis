// The dashboard's Portfolio page: every record that is, or could be, on the public website, in one list. Projects, papers and portfolio entries
// keep their own services and rules; this only reads them. The one thing kept here is the featured list. `shown` says what the website shows now (the projection decides, not a copy of its rules).
const { HubError } = require('./errors');
const projection = require('./portfolioProjection');
const papers = require('./papers');

const list = (v) => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch (e) { return []; } };

// What a visitor would miss. A detail page is optional, so it is not counted as missing.
const gaps = (x) => [!x.image && 'picture', !x.summary && 'description', !x.links && 'links'].filter(Boolean);

const FEATURED_MAX = 12;

function board(db) {
    const featured = new Map(db.prepare('SELECT public_id, position FROM portfolio_featured').all().map((r) => [r.public_id, r.position]));
    const onSite = new Map(projection.full(db).portfolio.map((e) => [Number(e.id), e]));
    const row = (kind, ref, r, more) => {
        const x = {
            kind, ref, public_id: r.public_id, title: r.title, summary: r.summary || null, image: r.image || null, date: r.date_text || null, date_sort: r.date_sort || null,
            categories: list(r.categories), tech: list(r.tech), links: list(r.links).length, has_page: Boolean(r.page), shown: r.public_id != null && onSite.has(r.public_id), featured: featured.get(r.public_id) || null, ...more,
        };
        return { ...x, missing: x.shown ? gaps(x) : [] };
    };
    const columns = "public_id, title, summary, image, date_text, date_sort, categories, tech, links, length(coalesce(page_md, '')) > 0 AS page";
    const items = [
        ...db.prepare(`SELECT slug, ${columns} FROM projects`).all().map((r) => row('project', r.slug, r)),
        ...db.prepare(`SELECT id, ${columns} FROM portfolio_entries`).all().map((r) => row('entry', r.id, r)),
        ...db.prepare('SELECT id, slug, public_id, title, abstract, pub_image, pub_pdf, pub_url, doi, pub_date, pub_type, publisher, citation_count FROM papers').all().map((r) => row('paper', r.slug, {
            public_id: r.public_id, title: r.title, summary: r.abstract, image: r.pub_image && projection.MEDIA + r.pub_image, date_text: r.pub_date, date_sort: r.pub_date,
            categories: JSON.stringify([projection.PAPER_CATEGORY]), tech: JSON.stringify([papers.PUB_TYPES[r.pub_type], r.publisher].filter(Boolean)), links: JSON.stringify([r.pub_pdf, r.pub_url, r.doi].filter(Boolean)),
        }, { citations: r.citation_count, through: projection.coveredBy(db, r.id).map((p) => p.title) })),
    ];
    // Newest first; what has no date goes last.
    items.sort((a, b) => String(b.date_sort || '').localeCompare(String(a.date_sort || '')) || (b.public_id || 0) - (a.public_id || 0) || a.title.localeCompare(b.title));
    return { items, categories: require('./projectCategories').list(db).categories };
}

// Replaces the featured list: `ids` are public ids in order. A new one must be on the website; one that was hidden since may stay, and is simply
// not sent to the public until it is back.
function setFeatured(db, ids) {
    if (!Array.isArray(ids) || ids.length > FEATURED_MAX || !ids.every(Number.isInteger) || new Set(ids).size !== ids.length) throw new HubError(400, 'bad_request', `ids is a list of up to ${FEATURED_MAX} different public ids.`);
    return db.transaction(() => {
        const was = db.prepare('SELECT public_id FROM portfolio_featured ORDER BY position').all().map((r) => r.public_id);
        const onSite = new Set(projection.full(db).portfolio.map((e) => e.id));
        const bad = ids.find((id) => !was.includes(id) && !onSite.has(id));
        if (bad !== undefined) throw new HubError(400, 'not_shown', `Entry ${bad} is not on the website, so it cannot be featured.`);
        if (JSON.stringify(ids) === JSON.stringify(was)) return { status: 'unchanged', featured: ids };
        db.prepare('DELETE FROM portfolio_featured').run();
        ids.forEach((id, i) => db.prepare('INSERT INTO portfolio_featured (public_id, position) VALUES (?, ?)').run(id, i + 1));
        return { status: 'updated', featured: ids };
    })();
}

module.exports = { board, setFeatured, FEATURED_MAX };
