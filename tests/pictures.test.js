// services/lib/pictures.js: only PNG, JPEG, WebP and GIF are ever opened.
const plain = require('sharp');
const path = require('path');
const fs = require('fs');
const os = require('os');

const make = () => plain({ create: { width: 8, height: 6, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 0.5 } } });
const files = {};
let sharp;
beforeAll(async () => {
    for (const type of ['png', 'jpeg', 'webp', 'gif', 'tiff']) files[type] = await make().toFormat(type).toBuffer();
    files.avif = await make().avif().toBuffer();
    files.svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6"/></svg>');
    sharp = require('../services/lib/pictures');
});

test.each(['png', 'jpeg', 'webp', 'gif'])('%s is opened', async (type) => {
    expect(await sharp(files[type]).metadata()).toMatchObject({ format: type, width: 8, height: 6 });
});
test.each(['tiff', 'avif', 'svg'])('%s is not, from memory or from a file', async (type) => {
    await expect(sharp(files[type]).metadata()).rejects.toThrow();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-'));
    try {
        fs.writeFileSync(path.join(dir, 'x.png'), files[type]);
        await expect(sharp(path.join(dir, 'x.png')).metadata()).rejects.toThrow();
    } finally { fs.rmSync(dir, { recursive: true }); }
});
test('nothing else in the hub takes sharp directly', () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', 'dist-next', 'public'].includes(e.name) ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
    const users = ['services', 'routes', 'utils', 'scripts'].flatMap((d) => walk(path.join(__dirname, '..', d))).filter((f) => f.endsWith('.js') && /require\(\s*['"`]sharp['"`]\s*\)/.test(fs.readFileSync(f, 'utf8')));
    expect(users.map((f) => path.basename(f))).toEqual(['pictures.js']);
});
