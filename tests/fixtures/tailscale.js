// A fake Tailscale LocalAPI on a unix socket (GET /localapi/v0/status), so tests never touch the real tailscaled.
// Every node, host name and address here is invented (documentation addresses only).
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const NEVER = '0001-01-01T00:00:00Z';
let n = 0;

// peer('n1', 'builder-box', { os: 'linux', online: true, lastSeen: '2026-11-20T10:00:00Z', tags: true, exit: true, ip: '192.0.2.7' })
function peer(id, host, o = {}) {
    n += 1;
    return {
        ID: id, NodeID: 1000 + n, HostName: host, DNSName: `${String(o.dns || host).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}.tail-test.ts.net.`, OS: o.os == null ? 'linux' : o.os,
        TailscaleIPs: [o.ip || `192.0.2.${10 + n}`], Online: o.online === true, LastSeen: o.online ? NEVER : (o.lastSeen || NEVER), ExitNode: o.exit === true,
        ...(o.tags ? { Tags: ['tag:server'] } : {}), ...(o.shared ? { ShareeNode: true } : {}),
    };
}

const status = (self, peers, extra = {}) => ({
    Version: '1.0-test', BackendState: 'Running', MagicDNSSuffix: 'tail-test.ts.net', Self: self, Peer: Object.fromEntries(peers.map((p) => [`nodekey:${p.ID}`, p])), ...extra,
});

// start() -> { socket, set(body), mode(m), hits(), close() }. Modes: ok (default), badjson, hang, http500, http403, empty.
async function start() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-ts-'));
    const socket = path.join(dir, 'tailscaled.sock');
    let body = status(peer('nSELF', 'hub-host', { online: true }), []);
    let m = 'ok';
    let hits = 0;
    const sockets = new Set();
    const server = http.createServer((req, res) => {
        hits += 1;
        if (req.url !== '/localapi/v0/status') { res.statusCode = 404; return res.end('no'); }
        if (m === 'hang') return undefined;
        if (m === 'http500') { res.statusCode = 500; return res.end('boom'); }
        if (m === 'http403') { res.statusCode = 403; return res.end('denied'); }
        if (m === 'badjson') { res.setHeader('Content-Type', 'application/json'); return res.end('{not json'); }
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(body));
    });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(socket, resolve));
    return {
        socket, dir,
        set: (b) => { body = b; },
        mode: (x) => { m = x; },
        hits: () => hits,
        close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); },
    };
}

module.exports = { peer, status, start, NEVER };
