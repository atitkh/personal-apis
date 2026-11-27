// The publish lint: each pattern, a clean project, and the things that must NOT be flagged. Everything is invented.
const { lint, ownHosts } = require('../services/projectsLint');

const one = (fields) => lint({ title: 'Demo', ...fields });
const kinds = (fields) => one(fields).map((f) => f.kind);

test('a clean project has no findings; normal https urls, versions and public paths are not flagged', () => {
    expect(lint({
        title: 'Zorblax Console', summary: 'A console, v1.0 shipped on 2026-11-27, 3.14.159 and 1.2.3.4.5 are numbers.',
        page_md: 'See https://github.com/home/zorblax and https://example.com/media/clip.mp4 or http://example.org:8080/x.\nUses sk-learn and pak_ is a prefix. Run it on node 20.10.0.',
        tech: ['Node.js', 'Docker'], categories: ['Web'], image: '/portfolio/atit/img?name=a.png', video: 'https://youtu.be/abc',
        links: [{ label: 'Repo', url: 'https://github.com/example/zorblax' }], extras: { more: 'a/b', _legacy: { key_order: ['a'] } },
        locations: [], deployments: [],
    })).toEqual([]);
    expect(lint({})).toEqual([]);
    expect(lint(null)).toEqual([]);
});

test.each([
    ['10.x', 'host at 10.0.0.12 here'],
    ['192.168.x', 'router 192.168.1.1'],
    ['172.16', 'on 172.16.4.9'],
    ['172.31', 'on 172.31.255.254'],
    ['tailscale 100.64', 'node 100.64.0.7'],
    ['tailscale 100.127', 'node 100.127.1.1'],
    ['127.0.0.1', 'curl 127.0.0.1:3000'],
])('private address: %s', (_n, text) => {
    expect(kinds({ summary: text })).toEqual(['private_ip']);
});

test('addresses outside the private ranges are not flagged', () => {
    expect(kinds({ summary: '172.15.0.1 172.32.0.1 100.63.0.1 100.128.0.1 8.8.8.8 110.0.0.1 1.10.0.0.1' })).toEqual([]);
});

test.each([
    ['localhost', 'open http://localhost:8080/x'],
    ['LOCALHOST', 'LOCALHOST works'],
    ['.local', 'ssh vortex-box.local now'],
])('local host name: %s', (_n, text) => {
    expect(kinds({ page_md: text })).toEqual(['local_host']);
});

test('.local inside a longer name is not a local host', () => {
    expect(kinds({ summary: 'see config.local.js and my-localhost-app and locale' })).toEqual([]);
});

test.each([
    ['/home/', 'edit /home/voltex/app/x.js'],
    ['/media/', 'data in /media/voltex/VS1/Docker'],
    ['/Users/', 'at /Users/atit/Desktop'],
    ['windows', 'open C:\\Users\\atit\\x'],
])('absolute path: %s', (_n, text) => {
    expect(kinds({ summary: text })).toEqual(['absolute_path']);
});

test.each([
    ['pak_', 'key pak_abcdefghij1234567890'],
    ['hat_', 'key hat_abcdefghij1234567890'],
    ['hrt_', 'key hrt_abcdefghij1234567890'],
    ['sk-', 'key sk-abcdefghijklmnopqrstuv'],
    ['ghp_', 'key ghp_abcdefghijklmnopqrstuvwxyz0123'],
    ['glpat-', 'key glpat-abcdefghijklmnopqrstuvwx'],
])('token shape: %s, and the excerpt never holds the whole token', (_n, text) => {
    const found = one({ summary: text });
    expect(found.map((f) => f.kind)).toEqual(['token']);
    const secret = text.slice(4);
    expect(found[0].excerpt).not.toContain(secret);
    expect(found[0].excerpt).not.toContain(secret.slice(0, 14));
});

test('hosts from locations and deployments are flagged wherever they appear in public text', () => {
    const p = {
        locations: [{ host: 'vortexbox', path: '/srv/app' }],
        deployments: [{ host: 'docker-host', url: 'https://hub.internal.example/app', port: 8080 }],
    };
    expect(ownHosts(p).sort()).toEqual(['docker-host', 'hub.internal.example', 'vortexbox']);
    const found = lint({ ...p, summary: 'Runs on VortexBox.', page_md: 'Deployed to hub.internal.example, also docker-host.', links: [{ label: 'x', url: 'https://hub.internal.example/x' }] });
    expect(found.map((f) => `${f.kind}:${f.field}`).sort()).toEqual(['own_host:links', 'own_host:page_md', 'own_host:page_md', 'own_host:summary']);
    expect(lint({ ...p, summary: 'vortexboxes are fine, and notvortexbox too' })).toEqual([]);
    expect(lint({ locations: [{ host: 'pi', path: '/x' }], summary: 'pi is a number, a pie' })).toEqual([]);
});

test('every public field is scanned and named; private fields are not', () => {
    const f = one({
        summary: '10.1.1.1', page_md: '192.168.0.2', title: 'x 10.9.9.9', tech: ['10.3.3.3'], image: '/home/a/b.png', video: 'http://localhost/v',
        links: [{ label: 'a', url: 'http://192.168.5.5/' }], extras: { more: 'ghp_abcdefghijklmnopqrstuvwxyz0123' }, doi: '10.4.4.4',
        notes_md: '10.5.5.5 /home/x', commands: [{ label: 'l', command: 'ssh 10.6.6.6' }], stack_notes: 'localhost', gotchas: '/media/x',
    });
    expect(f.map((x) => x.field).sort()).toEqual(['doi', 'extras', 'image', 'links', 'page_md', 'summary', 'tech', 'title', 'video']);
});

test('findings carry kind, label, field and a short excerpt; repeats collapse; the list is capped', () => {
    const f = one({ summary: 'at 10.0.0.1 and again 10.0.0.1' });
    expect(f).toEqual([{ kind: 'private_ip', field: 'summary', excerpt: expect.stringContaining('10.0.0.1'), label: 'Private address' }]);
    expect(f[0].excerpt.length).toBeLessThanOrEqual(90);
    const many = Array.from({ length: 80 }, (_v, i) => `10.0.${i}.1`).join(' ');
    expect(one({ page_md: many }).length).toBe(40);
});
