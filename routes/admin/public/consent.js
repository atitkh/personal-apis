// OAuth consent for /hub/mcp (services/oauth.js). An MCP client's /authorize request lands here as ?req=<id>. Without a
// dashboard session the sign-in screen comes first, then this page again. It shows the app, where it returns to and
// what it may use: read scopes of the domains agents can see (ticked, except lifelog, health and papers), writes behind "Allow changes"
// (never ticked). Approve or Decline sends the browser back to the app.
import { h, button, icon } from './ui.js';
import { api } from './api.js';
import { renderSignIn } from './views/signin.js';

const root = document.getElementById('app');
const reqId = new URLSearchParams(location.search).get('req') || '';

const card = (...kids) => root.replaceChildren(h('main', { class: 'signin consent' }, h('div', { class: 'signin-card consent-card' }, ...kids)));
const message = (title, text) => card(h('h1', { text: title }), h('p', { class: 'note', text }));

function checkbox(c, name) {
    const id = `sc-${c.scope.replace(/[^a-z0-9]/gi, '-')}`;
    return h('li', { class: 'consent-scope' },
        h('input', { type: 'checkbox', id, name, value: c.scope, checked: c.checked }),
        h('label', { for: id }, h('span', { text: c.label }), ' ', h('code', { text: c.scope })));
}

// "Select all" and "Select none" for one group of scope boxes (read or write).
function bulk(name) {
    const setAll = (on) => () => { for (const i of document.querySelectorAll(`input[type=checkbox][name="${name}"]`)) i.checked = on; };
    return h('div', { class: 'row' },
        button({ text: 'Select all', variant: 'quiet', size: 'small', onClick: setAll(true) }),
        button({ text: 'Select none', variant: 'quiet', size: 'small', onClick: setAll(false) }));
}

function render(p) {
    document.title = `Connect ${p.client.name} - Personal hub`;
    const error = h('p', { class: 'field-error', role: 'alert' });
    const picked = () => [...root.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value);
    const go = (path, body) => async () => {
        error.textContent = '';
        for (const b of root.querySelectorAll('button')) b.disabled = true;
        try {
            const out = await api(`/oauth/pending/${encodeURIComponent(p.id)}/${path}`, { method: 'POST', body });
            location.assign(out.redirect);
        } catch (err) {
            error.textContent = err.message;
            for (const b of root.querySelectorAll('button')) b.disabled = false;
        }
    };
    const approve = button({ text: 'Approve', iconName: 'check', onClick: () => go('approve', { scopes: picked() })() });
    const deny = button({ text: 'Decline', variant: 'quiet', onClick: go('deny') });
    card(
        h('h1', { text: `Connect ${p.client.name}?` }),
        h('p', { class: 'signin-note', role: 'status' }, icon('info'),
            h('span', {}, 'After you answer, the browser goes back to ', h('strong', { text: p.redirect.host }), '. Approve only an app you just connected yourself.')),
        h('p', { class: 'note' }, 'Return address: ', h('code', { text: p.redirect.uri })),
        h('fieldset', { class: 'consent-group' },
            h('legend', { text: 'It may read' }),
            bulk('read'),
            h('ul', { class: 'consent-scopes' }, p.choices.read.map((c) => checkbox(c, 'read')))),
        p.choices.write.length ? h('details', { class: 'consent-group' },
            h('summary', { text: 'Allow changes (not ticked by default)' }),
            h('p', { class: 'note', text: "Changes also need the domain's agent access set to Read and write on the overview." }),
            bulk('write'),
            h('ul', { class: 'consent-scopes' }, p.choices.write.map((c) => checkbox(c, 'write')))) : null,
        error,
        h('div', { class: 'row consent-actions' }, deny, approve));
}

async function start() {
    if (!reqId) return message('Nothing to approve', 'This page opens when an app asks to connect to the hub.');
    try {
        const s = await api('/session');
        if (!s.authenticated) {
            return renderSignIn(root, start, { note: 'Sign in to approve an app that wants to connect to the hub.' });
        }
        render(await api(`/oauth/pending/${encodeURIComponent(reqId)}`));
    } catch (err) {
        message('Cannot continue', err.message);
    }
}

start();
