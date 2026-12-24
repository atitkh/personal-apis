// Points the portfolio's records at the hub's own copies of their pictures and animations (portfolio-media-import.js --copy
// stores them first), or back at the original addresses.
//   node scripts/portfolio-media-links.js                dry run: what would change
//   node scripts/portfolio-media-links.js --apply        changes the project records (one new revision each)
//   node scripts/portfolio-media-links.js --back [--apply]   the way back
// The highlights live in routes/portfolio/atit/atit.json, a git-tracked file: --file writes them too. Only the highlights'
// own lines change there: the file's old copies of projects are the fallback for a broken database and keep the outside addresses.
const fs = require('fs');
const db = require('../db');
const links = require('../services/portfolioLinks');
const projection = require('../services/portfolioProjection');

const switchProjects = (conn, { back = false, apply = false } = {}) => links.rewriteProjects(conn, links.pairsOf(conn, back), {
    apply, actor: 'portfolio-media-links', note: back ? 'Media links back to the original addresses' : 'Media served by the hub',
});

module.exports = { switchProjects, BASE: links.BASE };

if (require.main === module) {
    const has = (a) => process.argv.includes(a);
    const conn = db.get();
    const opts = { back: has('--back'), apply: has('--apply') };
    const done = switchProjects(conn, opts);
    for (const p of done) console.log(`${p.slug}: ${p.fields.join(', ')}`);
    const before = fs.readFileSync(projection.ATIT_JSON, 'utf8');
    const after = links.rewriteFile(conn, before, links.pairsOf(conn, opts.back));
    console.log(`${done.length} projects; highlights file ${before === after ? 'unchanged' : 'differs'}`);
    if (opts.apply && has('--file') && before !== after) fs.writeFileSync(projection.ATIT_JSON, after);
    if (!opts.apply) console.log('Dry run: nothing was written.');
}
