// Files the press, talks and events of routes/portfolio/atit/atit.json as records of the hub (services/portfolioEntries.js).
//   node scripts/portfolio-entries-import.js [--apply]     without --apply it only lists them
const entries = require('../services/portfolioEntries');

const out = entries.importFile(require('../db').get(), { dryRun: !process.argv.includes('--apply'), actor: 'import' });
for (const e of out.entries) console.log(`${e.public_id}  ${e.title}`);
console.log(`${out.entries.length} ${out.dry_run ? 'to file (dry run)' : 'filed'}`);
