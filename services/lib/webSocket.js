// A small WebSocket client (RFC 6455, text messages): Node 20 has none of its own and the hub has no package for it. No redirects, no
// compression, no reconnecting: services/connections does that. Errors carry a code, never an address or a header.
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TEXT = 1, CLOSE = 8, PING = 9, PONG = 10;
const acceptOf = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');
const failure = (code) => Object.assign(new Error(code), { code });

// One whole frame. A client masks what it sends, a server does not.
function frame(opcode, payload, masked = true) {
    const data = Buffer.from(payload);
    const n = data.length;
    const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    head[0] = 0x80 | opcode;
    head[1] = (masked ? 0x80 : 0) | (n < 126 ? n : n < 65536 ? 126 : 127);
    if (head.length === 4) head.writeUInt16BE(n, 2);
    if (head.length === 10) head.writeBigUInt64BE(BigInt(n), 2);
    if (!masked) return Buffer.concat([head, data]);
    const mask = crypto.randomBytes(4);
    for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
    return Buffer.concat([head, mask, data]);
}

// Feed it chunks; onFrame({ fin, opcode, data }) for each whole frame. Throws on one that is too big or uses an extension.
function reader(onFrame, maxBytes) {
    let chunks = [], total = 0, need = 2;
    return (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
        if (total < need) return; // a big message comes in many pieces: join them once
        let buf = Buffer.concat(chunks);
        for (need = 2; buf.length >= need;) {
            const short = buf[1] & 0x7f;
            const at = short < 126 ? 2 : short === 126 ? 4 : 10;
            const start = at + (buf[1] & 0x80 ? 4 : 0);
            if (buf.length < start) { need = start; break; }
            const size = short < 126 ? short : short === 126 ? buf.readUInt16BE(2) : Number(buf.readBigUInt64BE(2));
            if (buf[0] & 0x70) throw failure('protocol');
            if (size > maxBytes) throw failure('too_big');
            if (buf.length < start + size) { need = start + size; break; }
            const data = Buffer.from(buf.subarray(start, start + size));
            if (start > at) for (let i = 0; i < size; i++) data[i] ^= buf[at + (i & 3)];
            onFrame({ fin: Boolean(buf[0] & 0x80), opcode: buf[0] & 0x0f, data });
            buf = buf.subarray(start + size);
            need = 2;
        }
        chunks = buf.length ? [buf] : [];
        total = buf.length;
    };
}

// Resolves to { send(text), close() } once the other side agreed. onMessage(text) per message, onClose() once, after a connection that had opened.
function open(url, { onMessage, onClose, lookup, timeout = 10000, maxBytes = 64 * 1024 * 1024 }) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        const secure = u.protocol === 'wss:' || u.protocol === 'https:';
        const key = crypto.randomBytes(16).toString('base64');
        const req = (secure ? https : http).request({
            hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, agent: false, lookup,
            headers: { Host: u.host, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', 'User-Agent': 'personal-hub' },
        });
        const timer = setTimeout(() => req.destroy(failure('timeout')), timeout);
        req.on('error', (err) => { clearTimeout(timer); reject(err); });
        // Any plain answer, a redirect too, is a no
        req.on('response', (res) => { clearTimeout(timer); reject(failure(res.statusCode >= 300 && res.statusCode < 400 ? 'redirect' : 'no_websocket')); req.destroy(); });
        req.on('upgrade', (res, socket, head) => {
            clearTimeout(timer);
            if (res.headers['sec-websocket-accept'] !== acceptOf(key)) { socket.destroy(); reject(failure('no_websocket')); return; }
            let parts = [], size = 0;
            const read = reader(({ fin, opcode, data }) => {
                if (opcode === PING) socket.write(frame(PONG, data));
                else if (opcode === CLOSE) socket.end(frame(CLOSE, data.subarray(0, 2)));
                else if (opcode <= 2) {
                    parts.push(data);
                    size += data.length;
                    if (size > maxBytes) throw failure('too_big');
                    if (!fin) return;
                    const text = Buffer.concat(parts).toString('utf8');
                    parts = [];
                    size = 0;
                    onMessage(text);
                }
            }, maxBytes);
            const take = (chunk) => { try { if (!socket.destroyed) read(chunk); } catch (e) { socket.destroy(); } };
            socket.setTimeout(0);
            socket.setNoDelay(true);
            socket.on('error', () => {}); // 'close' follows
            socket.on('close', () => onClose());
            socket.on('data', take);
            resolve({
                send: (text) => { if (socket.writable) socket.write(frame(TEXT, text)); },
                close: () => { if (socket.writable) socket.end(frame(CLOSE, Buffer.from([0x03, 0xe8]))); setTimeout(() => socket.destroy(), 1000).unref(); },
            });
            if (head.length) setImmediate(take, head);
        });
        req.end();
    });
}

module.exports = { open, frame, reader, acceptOf, TEXT };
