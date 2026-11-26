// Connected apps: MCP clients that signed in with OAuth (services/oauth.js) and the scopes each was given on the consent
// page, when it was approved and last used. Revoke ends the grant and every token it gave out at once.
import { h, icon, button, when, ago, plural, emptyState, toast, confirmDialog, copyButton, pageHeader } from '../ui.js';

export async function render(ctx) {
    const a = await ctx.api('/oauth/apps');

    const revoke = (g) => async () => {
        const ok = await confirmDialog({
            title: `Revoke ${g.name}?`,
            body: 'The app loses access at once: its access and refresh tokens stop working. To use it again, connect it again and approve it on the consent page.',
            confirm: 'Revoke',
            danger: true,
        });
        if (!ok) return;
        try {
            await ctx.api(`/oauth/apps/${g.id}`, { method: 'DELETE' });
            toast(`${g.name} revoked`);
            ctx.rerender();
        } catch (err) {
            toast(err.message, { kind: 'bad' });
        }
    };

    const list = a.grants.length
        ? h('div', { class: 'table-wrap' }, h('table', { class: 'stack apps-table' },
            h('thead', {}, h('tr', {}, ['App', 'Scopes', 'Approved', 'Last used', ''].map((t) => h('th', { scope: 'col', text: t })))),
            h('tbody', {}, a.grants.map((g) => h('tr', { 'data-grant': String(g.id) },
                h('th', { scope: 'row', class: 'cell-main' },
                    h('span', { text: g.name }),
                    g.redirectHosts.length ? h('span', { class: 'note', text: ` (returns to ${g.redirectHosts.join(', ')})` }) : null),
                h('td', { 'data-label': 'Scopes' }, h('ul', { class: 'scope-list' }, g.scopes.map((s) => h('li', {}, h('code', { text: s }))))),
                h('td', { 'data-label': 'Approved' }, h('time', { datetime: g.createdAt, title: when(g.createdAt), text: ago(g.createdAt) })),
                h('td', { 'data-label': 'Last used', text: g.lastUsedAt ? ago(g.lastUsedAt) : 'Never' }),
                h('td', { class: 'cell-side' }, button({ text: 'Revoke', variant: 'danger', size: 'small', label: `Revoke ${g.name}`, onClick: revoke(g) })))))))
        : emptyState({
            title: a.enabled ? 'No app is connected.' : 'OAuth is off.',
            text: a.enabled
                ? 'Add the endpoint below as a custom connector in an MCP client. It sends you to a consent page here, and the app shows up in this list once you approve it.'
                : 'Set HUB_PUBLIC_URL (and ADMIN_KEY) for the hub to let MCP clients sign in with OAuth. API keys work either way.',
            iconName: 'agents',
        });

    const endpoint = a.resource ? (() => {
        const field = h('input', { type: 'text', class: 'secret', readonly: true, value: a.resource, 'aria-label': 'MCP endpoint URL', onfocus: (e) => e.target.select() });
        return h('section', { class: 'panel endpoint-panel', 'aria-labelledby': 'apps-endpoint' },
            h('h2', { id: 'apps-endpoint', text: 'Connector URL' }),
            h('div', { class: 'copy-row' }, field, copyButton({ value: a.resource, field, text: 'Copy', done: 'Copied', size: 'small', label: 'Copy the connector URL' })),
            h('p', { class: 'note', text: `The client registers itself, then you approve it here. ${plural(a.clients, 'client')} registered (at most ${a.maxClients}); clients never approved are removed after 7 days. Access tokens last an hour, refresh tokens 30 days.` }));
    })() : null;

    return h('div', { class: 'view apps' },
        pageHeader({ lede: 'Apps that connected to the agent endpoint with OAuth instead of an API key. Each one sees only the scopes you ticked when you approved it, and only domains whose agent access is on.' }),
        h('section', { 'aria-labelledby': 'apps-list' },
            h('div', { class: 'section-head' },
                h('h2', { id: 'apps-list', class: 'section-title' }, icon('agents'), ' Connected apps'),
                h('a', { class: 'link', href: '#/activity', text: 'Activity' })),
            list),
        endpoint);
}
