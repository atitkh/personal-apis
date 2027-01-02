// The kinds of places are written down twice, for the server and for the admin page: they must not drift apart.
const fs = require('fs');
const path = require('path');
const { KINDS } = require('../services/places');

test('the admin page knows every kind, in the same order', () => {
    const text = fs.readFileSync(path.join(__dirname, '../admin-ui/src/components/placeKinds.ts'), 'utf8');
    const list = text.slice(text.indexOf('PLACE_KIND:'), text.indexOf('export const PLACE_KINDS'));
    expect([...list.matchAll(/^ {2}([a-z]+): \{/gm)].map((m) => m[1])).toEqual(KINDS);
});
test('what the page guesses from a name on the map is a kind', () => {
    const text = fs.readFileSync(path.join(__dirname, '../admin-ui/src/components/poi.tsx'), 'utf8');
    const guessed = [...text.matchAll(/^ {2}\[\/.*, '([a-z]+)'\],$/gm)].map((m) => m[1]);
    expect(guessed.length).toBeGreaterThan(15);
    expect(guessed.filter((k) => !KINDS.includes(k))).toEqual([]);
});
