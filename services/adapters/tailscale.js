// Tailscale's local status (read-only), for services/tailscaleSync.js. The hub reads the daemon's LocalAPI over its unix socket
// (GET /localapi/v0/status): no API key, no script, nothing leaves the host. Not a flight source, so it is not in adapters/index.js.
//
// NO TAILSCALE IS A NORMAL STATE: readStatus never throws. A missing socket, a permission problem, a stopped daemon, a slow or
// broken answer all come back as { ok: false, error, reason } with a short code and a plain sentence. Nothing is logged here.
//   readStatus({ socketPath, timeoutMs, now })  async -> { ok: true, backend_state, self: Node|null, peers: [Node], magic_dns_suffix }
//                                                    or { ok: false, error, reason }
//   Node: { node_id (Tailscale's stable id string), hostname, dns_name (no trailing dot), os, online, last_seen (ISO or null),
//           ips: [string], exit_node, tagged, mobile, shared (a machine another tailnet user shared with this one), self }
// Errors: not_found, denied, refused, timeout, bad_response, too_big, stopped (the daemon answers but is not running).
const http = require('http');

const DEFAULT_SOCKET = '/var/run/tailscale/tailscaled.sock';
const TIMEOUT_MS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const MOBILE_OS = ['ios', 'android'];

const REASONS = {
    not_found: 'Tailscale not found on this host',
    denied: 'Tailscale is installed but the hub may not read its socket',
    refused: 'Tailscale is installed but not running',
    timeout: 'Tailscale did not answer in time',
    bad_response: 'Tailscale answered something the hub could not read',
    too_big: 'Tailscale answered with more data than the hub reads',
    stopped: 'Tailscale is installed but not connected to a tailnet',
};

const fail = (error) => ({ ok: false, error, reason: REASONS[error] || 'Tailscale is not available' });
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function errorCode(e) {
    const c = e && e.code;
    if (c === 'ENOENT' || c === 'ENOTDIR') return 'not_found';
    if (c === 'EACCES' || c === 'EPERM') return 'denied';
    if (c === 'ECONNREFUSED' || c === 'ECONNRESET' || c === 'EPIPE') return 'refused';
    if (c === 'ETIMEDOUT') return 'timeout';
    return 'not_found';
}

// Tailscale writes "0001-01-01T00:00:00Z" for "never"/"now (online)"; anything before 2000 is no date.
function isoDate(t) {
    const ms = typeof t === 'string' ? Date.parse(t) : NaN;
    return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) ? new Date(ms).toISOString() : null;
}

function mapNode(n, self) {
    if (!n || typeof n !== 'object') return null;
    const id = str(n.ID) || (Number.isFinite(n.NodeID) ? `n${n.NodeID}` : null);
    const hostname = str(n.HostName);
    const dns = str(n.DNSName);
    if (!id || !(hostname || dns)) return null;
    const os = str(n.OS);
    return {
        node_id: id,
        hostname: hostname || dns.split('.')[0],
        dns_name: dns ? dns.replace(/\.$/, '') : null,
        os,
        online: n.Online === true,
        last_seen: isoDate(n.LastSeen),
        ips: (Array.isArray(n.TailscaleIPs) ? n.TailscaleIPs : []).filter((x) => typeof x === 'string').slice(0, 8),
        exit_node: n.ExitNode === true,
        tagged: Array.isArray(n.Tags) && n.Tags.length > 0,
        mobile: os ? MOBILE_OS.includes(os.toLowerCase()) : false,
        shared: n.ShareeNode === true,
        self: Boolean(self),
    };
}

// One GET over the socket. Resolves { ok, body } or { ok: false, error }.
function get(socketPath, path, timeoutMs) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; resolve(v); } };
        let req;
        try {
            req = http.request({ socketPath, path, method: 'GET', headers: { Host: 'local-tailscaled.sock', Accept: 'application/json' } }, (res) => {
                const chunks = [];
                let size = 0;
                res.on('data', (c) => {
                    size += c.length;
                    if (size > MAX_BYTES) { done({ ok: false, error: 'too_big' }); req.destroy(); return; }
                    chunks.push(c);
                });
                res.on('end', () => {
                    if (res.statusCode === 403) return done({ ok: false, error: 'denied' });
                    if (res.statusCode !== 200) return done({ ok: false, error: 'bad_response' });
                    try { done({ ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch (e) { done({ ok: false, error: 'bad_response' }); }
                });
                res.on('error', () => done({ ok: false, error: 'bad_response' }));
            });
        } catch (e) { return done({ ok: false, error: errorCode(e) }); }
        const timer = setTimeout(() => { done({ ok: false, error: 'timeout' }); req.destroy(); }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
        req.on('error', (e) => { clearTimeout(timer); done({ ok: false, error: errorCode(e) }); });
        req.on('close', () => clearTimeout(timer));
        req.end();
    });
}

async function readStatus({ socketPath = DEFAULT_SOCKET, timeoutMs = TIMEOUT_MS } = {}) {
    try {
        const res = await get(String(socketPath || DEFAULT_SOCKET), '/localapi/v0/status', timeoutMs);
        if (!res.ok) return fail(res.error);
        const b = res.body;
        if (!b || typeof b !== 'object' || Array.isArray(b)) return fail('bad_response');
        if (b.BackendState !== 'Running') return fail('stopped');
        const peers = Object.values(b.Peer && typeof b.Peer === 'object' ? b.Peer : {}).map((p) => mapNode(p, false)).filter(Boolean);
        return { ok: true, backend_state: b.BackendState, self: mapNode(b.Self, true), peers, magic_dns_suffix: str(b.MagicDNSSuffix) };
    } catch (e) {
        return fail('not_found');
    }
}

module.exports = { DEFAULT_SOCKET, REASONS, readStatus, mapNode, isoDate, errorCode };
