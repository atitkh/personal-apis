// The Tailscale pieces of the dashboard (stage 8): the green/grey/unknown dot with its words, the state block in Settings > General
// (state, last sync, counts, Sync now, the six settings) and the suggestions panel (Add / Dismiss) shown on the Entities page under
// the Devices filter and in Settings. Everything is read from /api/entities/tailscale; with no Tailscale on the host the block just
// says so (a normal state, never an error). Tailnet IPs are not shown here.
import { h, button, toggleSwitch, toast, plural, when, ago, hidden } from '../ui.js';

// online: true / false / null (unknown: Tailscale unavailable or never read), lastSeen: ISO or null.
export const tsWords = (online, lastSeen) => (online === true ? 'online on Tailscale' : online === false ? `offline${lastSeen ? `, last seen ${ago(lastSeen)}` : ''}` : lastSeen ? `Tailscale unknown, last seen ${ago(lastSeen)}` : 'Tailscale status unknown');
export const tsDot = (online, lastSeen) => h('span', { class: `ts-dot ${online === true ? 'is-on' : online === false ? 'is-off' : 'is-unknown'}`, 'data-key': 'ts-dot', role: 'img', 'aria-label': tsWords(online, lastSeen), title: tsWords(online, lastSeen) });

const OS = { ios: 'iOS', macos: 'macOS', linux: 'Linux', windows: 'Windows', android: 'Android', freebsd: 'FreeBSD' };
const osWord = (os) => (os ? OS[String(os).toLowerCase()] || os : '');

let fid = 0;
const field = (label, input, help) => {
    fid += 1;
    input.id = `ts-f-${fid}`;
    return h('div', { class: 'field' }, h('label', { for: input.id, text: label }), input, help ? h('p', { class: 'note', text: help }) : null);
};

// The waiting peers. onChange(data) gets the refreshed payload after an Add or Dismiss.
export function suggestionsPanel(ctx, ts, onChange) {
    const list = ts.suggestions || [];
    if (!list.length) return null;
    const act = async (s, what, btn) => {
        btn.disabled = true;
        try {
            const r = await ctx.api(`/entities/tailscale/suggestions/${s.id}/${what}`, { method: 'POST', body: {} });
            toast(what === 'accept' ? `Added ${s.hostname} as a device` : `Dismissed ${s.hostname}`, { kind: 'good' });
            onChange(r);
        } catch (e) { toast(`Could not ${what === 'accept' ? 'add' : 'dismiss'} it. ${e.message}`, { kind: 'bad' }); btn.disabled = false; }
    };
    return h('section', { class: 'panel ts-suggest', 'data-key': 'ts-suggestions', 'aria-labelledby': 'ts-sug-h' },
        h('h2', { id: 'ts-sug-h', text: `On your tailnet, not in the registry (${list.length})` }),
        h('p', { class: 'note', text: 'Machines Tailscale knows that no device claims yet. Add makes a machine (a device) for it; Dismiss keeps it out for good.' }),
        h('ul', { class: 'ts-sug-list' }, list.map((s) => {
            const addBtn = button({ text: 'Add', size: 'small', 'data-key': `ts-add:${s.id}`, label: `Add ${s.hostname} as a device` });
            const skipBtn = button({ text: 'Dismiss', variant: 'quiet', size: 'small', 'data-key': `ts-dismiss:${s.id}`, label: `Dismiss ${s.hostname}` });
            addBtn.addEventListener('click', () => act(s, 'accept', addBtn));
            skipBtn.addEventListener('click', () => act(s, 'dismiss', skipBtn));
            return h('li', { class: 'ts-sug', 'data-key': `ts-sug:${s.id}` },
                tsDot(s.online, s.last_seen),
                h('span', { class: 'ts-sug-name', text: s.hostname }),
                h('span', { class: 'muted', text: [osWord(s.os), s.online ? 'online' : s.last_seen ? `last seen ${ago(s.last_seen)}` : ''].filter(Boolean).join(', ') }),
                h('span', { class: 'ts-sug-actions' }, addBtn, skipBtn));
        })));
}

const STATE_WORD = { available: 'Reading the tailnet', unavailable: 'Not available', unknown: 'Not read yet' };

// Settings > General: state, Sync now, counts and the settings. `ts` is GET /entities/tailscale.
export function tailscaleSection(ctx, ts) {
    const s = ts.settings;
    const err = h('p', { class: 'error', role: 'alert', id: 's-ts-err' });
    const state = h('dl', { class: 'facts', 'data-key': 'ts-state' },
        h('dt', { text: 'State' }), h('dd', { 'data-key': 'ts-state-word' }, h('span', { class: `ts-dot ${ts.state === 'available' ? 'is-on' : 'is-unknown'}`, 'aria-hidden': 'true' }), ` ${STATE_WORD[ts.state] || ts.state}${ts.reason ? `: ${ts.reason}` : ''}`),
        ts.synced_at ? [h('dt', { text: 'Last sync' }), h('dd', { title: when(ts.synced_at), text: ago(ts.synced_at) })] : null,
        ts.state === 'available' ? [h('dt', { text: 'Counts' }), h('dd', { 'data-key': 'ts-counts', text: `${plural(ts.counts.matched, 'device')} matched, ${ts.counts.suggested} suggested${ts.counts.ambiguous ? `, ${ts.counts.ambiguous} ambiguous` : ''}${ts.counts.pruned ? `, ${ts.counts.pruned} pruned last time` : ''}` })] : null);
    const sync = button({ text: 'Sync now', variant: 'quiet', iconName: 'good', 'data-key': 'ts-sync' });
    sync.addEventListener('click', async () => {
        sync.disabled = true;
        try { await ctx.api('/entities/tailscale/sync', { method: 'POST', body: {} }); ctx.rerender(); } catch (e) { toast(`Could not sync. ${e.message}`, { kind: 'bad' }); sync.disabled = false; }
    });

    const flags = { sync: s.sync, ignore_mobile: s.ignore_mobile, auto_prune: s.auto_prune };
    const sw = (key, label, name) => {
        const text = h('span', { class: 'switch-text', text: flags[key] ? 'On' : 'Off' });
        const el = toggleSwitch({ checked: flags[key], label, key: name, onChange: (v) => { flags[key] = v; el.setChecked(v); text.textContent = v ? 'On' : 'Off'; } });
        return h('div', { class: 'field switch-field' }, el, text);
    };
    const num = (value, min, max, name) => h('input', { type: 'number', name, min: String(min), max: String(max), step: '1', value: String(value), inputmode: 'numeric' });
    const refresh = num(s.refresh_minutes, 0, 1440, 'tailscale_refresh_minutes');
    const stale = num(s.stale_days, 1, 3650, 'tailscale_stale_days');
    const alert = num(s.offline_alert_hours, 0, 8760, 'tailscale_offline_alert_hours');
    const socket = h('input', { type: 'text', name: 'tailscale_socket', value: s.socket, autocomplete: 'off', spellcheck: 'false' });
    const save = button({ text: 'Save Tailscale settings', iconName: 'good', 'data-key': 'save-tailscale' });
    save.addEventListener('click', async () => {
        err.textContent = '';
        for (const el of [refresh, stale, alert, socket]) el.removeAttribute('aria-invalid');
        save.disabled = true;
        try {
            await ctx.api('/settings', { method: 'PUT', body: { tailscale: {
                sync: flags.sync, ignore_mobile: flags.ignore_mobile, auto_prune: flags.auto_prune,
                refresh_minutes: Number(refresh.value), stale_days: Number(stale.value), offline_alert_hours: Number(alert.value), socket: socket.value.trim() || null } } });
            toast('Tailscale settings saved');
            ctx.rerender();
        } catch (e) {
            err.textContent = e.message;
            const bad = e.data && e.data.field && document.querySelector(`[name="${e.data.field}"]`);
            if (bad) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); }
        } finally { save.disabled = false; }
    });

    return h('section', { class: 'panel settings-form', 'aria-labelledby': 's-ts', 'data-key': 'tailscale-section' },
        h('h2', { id: 's-ts', text: 'Tailscale' }),
        h('p', { class: 'note', text: 'The hub reads Tailscale\'s local status on this host (no key, nothing leaves the host) to show which devices are online and when they were last seen. Without Tailscale on the host nothing happens and nothing fails.' }),
        state,
        h('div', { class: 'form-actions' }, sync),
        sw('sync', 'Read Tailscale automatically', 'tailscale-sync'),
        field('Refresh every (minutes)', refresh, 'From 1 to 1440; 0 switches the automatic read off (Sync now still works). Default 15.'),
        sw('ignore_mobile', 'Do not suggest phones and tablets', 'tailscale-ignore-mobile'),
        field('Stale after (days)', stale, 'Machines offline longer than this are not suggested; with auto-prune a device nothing else uses that is offline this long is deleted. Default 180.'),
        field('Offline alert after (hours)', alert, 'A device that hosts a project or has links raises a briefing item once it has been offline this long. 0 switches it off. Default 24.'),
        sw('auto_prune', 'Delete unused devices that left the tailnet', 'tailscale-auto-prune'),
        h('p', { class: 'note', text: 'Only a device the sync matched, with no links and no project using it, and only after a successful read. At most 5 per sync; the last state is kept so it can be put back by hand.' }),
        field('Socket path', socket, 'Where tailscaled listens. Default /var/run/tailscale/tailscaled.sock.'),
        err,
        h('div', { class: 'form-actions' }, save),
        hidden('Tailscale settings'));
}
