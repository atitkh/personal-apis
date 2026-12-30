// Home Assistant's long-term statistics as JSON on stdout, for scripts/home-assistant-health.py --all. They are only to be had over its
// WebSocket API, and Python has no WebSocket of its own. Needs node 22 or newer.
// Reads { url, token, start, end, ids } as JSON from stdin, so that the token shows in no process list.
// Writes { "<entity id>": [{ start (UTC ms), state, min, max }] }.
import { readFileSync } from 'node:fs';

const TIMEOUT_MS = 60000;
const { url, token, start, end, ids } = JSON.parse(readFileSync(0, 'utf8'));

const fail = (why) => { console.error(`statistics: ${why}`); process.exit(1); };
const ws = new WebSocket(`${url.replace(/^http/, 'ws').replace(/\/+$/, '')}/api/websocket`);
setTimeout(() => fail('no answer in time'), TIMEOUT_MS).unref();
ws.addEventListener('error', () => fail('no connection'));
ws.addEventListener('close', () => fail('closed before the answer'));
ws.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
    else if (m.type === 'auth_invalid') fail('the token was refused');
    else if (m.type === 'auth_ok') {
        ws.send(JSON.stringify({ id: 1, type: 'recorder/statistics_during_period', start_time: start, end_time: end, statistic_ids: ids, period: 'hour', types: ['state', 'min', 'max'] }));
    } else if (m.type === 'result') {
        if (!m.success) fail(m.error?.code || 'refused');
        const rows = Object.fromEntries(Object.entries(m.result).map(([id, list]) => [id, list.map((r) => ({ start: r.start, state: r.state ?? null, min: r.min ?? null, max: r.max ?? null }))]));
        process.stdout.write(JSON.stringify(rows), () => process.exit(0));
    }
});
