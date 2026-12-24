// BibTeX from the stored publication fields of papers (services/papers.js). The key is the paper's slug: it never changes, so a citation in a
// manuscript keeps working after another export. Text stays UTF-8; only what LaTeX reads as a command is escaped.
const papers = require('./papers');

const SPECIAL = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
const escape = (s) => String(s).replace(/[\\{}~^&%$#_]/g, (c) => SPECIAL[c] || `\\${c}`);
// Styles put titles in lower case; a word with a capital after its first letter or digit (DataEcho, XR, CARED-VR, 3D) is kept as it is.
const title = (s) => String(s).split(/(\s+)/).map((w) => (/[\p{L}\p{N}].*\p{Lu}/u.test(w) ? `{${escape(w)}}` : escape(w))).join('');
// Raw fields (doi, url): braces would end the field early, the rest is left for \url and \doi.
const raw = (s) => String(s).replace(/[{}\\]/g, (c) => encodeURIComponent(c));

const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
// "Ann One, Bo Two, Jr." -> [Ann One] and [Two, Jr., Bo]. With semicolons between the names, each is taken as written ("One, Ann; Two, Bo").
function authors(text) {
    const list = [];
    const semi = text.includes(';');
    for (const part of text.split(semi ? ';' : ',').map((x) => x.trim()).filter(Boolean)) {
        if (!semi && SUFFIX.test(part) && list.length) {
            const words = list.pop().split(' ');
            list.push(`${words.pop()}, ${part}, ${words.join(' ')}`);
        } else list.push(part.replace(/^and\s+/i, ''));
    }
    // " and " separates authors, so a name that holds it is one braced word.
    return list.map((n) => (/\sand\s/i.test(n) ? `{${escape(n)}}` : escape(n))).join(' and ');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const KINDS = {
    'conference-paper': ['inproceedings', 'booktitle'], poster: ['inproceedings', 'booktitle'], 'journal-article': ['article', 'journal'], 'book-chapter': ['incollection', 'booktitle'],
    book: ['book', 'series'], report: ['techreport', 'institution'],
};

function kindOf(p) {
    if (p.pub_type === 'thesis') {
        const words = `${p.pub_venue || ''} ${p.venue || ''}`;
        if (/\b(ph\.?\s?d|doctoral|dissertation)\b/i.test(words)) return ['phdthesis', 'school'];
        if (/\b(master'?s?|m\.?s\.?c?)\b/i.test(words)) return ['mastersthesis', 'school'];
    }
    return KINDS[p.pub_type] || ['misc', 'howpublished'];
}

// { key, bibtex, missing: fields a reference normally has that this paper does not }
function entry(p) {
    const [kind, venueField] = kindOf(p);
    const [year, month] = String(p.pub_date || '').split('-');
    const venue = p.pub_venue || p.venue;
    const fields = [
        ['title', `{${title(p.title)}}`],
        ['author', p.pub_authors && `{${authors(p.pub_authors)}}`],
        [venueField, venue && `{${escape(venue)}}`],
        ['year', year && `{${year}}`],
        ['month', month && MONTHS[Number(month) - 1]],
        ['pages', p.pages && `{${escape(p.pages.replace(/\s*[-‐-―]+\s*/g, '--'))}}`],
        ['publisher', p.publisher && ['inproceedings', 'incollection', 'book', 'article'].includes(kind) && `{${escape(p.publisher)}}`],
        ['doi', p.doi && `{${raw(p.doi)}}`],
        ['url', !p.doi && p.pub_url && `{${raw(p.pub_url)}}`],
    ].filter(([, v]) => v);
    const missing = [['authors', p.pub_authors], ['date', p.pub_date], ['venue', venue]].filter(([, v]) => !v).map(([k]) => k);
    return { key: p.slug, bibtex: `@${kind}{${p.slug},\n${fields.map(([k, v]) => `  ${k} = ${v}`).join(',\n')}\n}\n`, missing };
}

// One paper by slug, or every paper with the status published, newest first.
function exportOf(db, slug) {
    const list = slug ? [papers.get(db, slug)]
        : db.prepare("SELECT slug FROM papers WHERE status = 'published' ORDER BY pub_date IS NULL, pub_date DESC, slug").all().map((r) => papers.get(db, r.slug));
    const out = list.map(entry);
    return { count: out.length, bibtex: out.map((e) => e.bibtex).join('\n'), missing: out.filter((e) => e.missing.length).map((e) => ({ slug: e.key, fields: e.missing })) };
}

module.exports = { entry, authors, exportOf };
