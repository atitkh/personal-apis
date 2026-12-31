// The OAuth endpoints for /hub/mcp, from the MCP SDK (mounted at the app root, as the SDK requires):
//   /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource[/hub/mcp],
//   /authorize, /token, /register, /revoke
// The provider is services/oauth.js. Off (everything here answers 404 through the app's catch-all) unless HUB_PUBLIC_URL
// and ADMIN_KEY are set. The SDK router is built for the current public URL and rebuilt if it changes.
const express = require('express');
const { mcpAuthRouter } = require('@modelcontextprotocol/sdk/server/auth/router.js');
const { metadataHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/metadata.js');
const db = require('../db');
const oauth = require('../services/oauth');
const apiKeys = require('../services/apiKeys');

// Every scope a consent page could offer (the page itself offers only domains agents can see now). Never `*`.
function scopesSupported() {
    const registry = require('../services/mcp/registry');
    const all = new Set(Object.values(registry.GENERAL));
    for (const def of registry.TOOLS) {
        all.add(def.readScope);
        for (const scope of Object.values(def.levels || {})) all.add(scope);
        for (const a of Object.values(def.actions)) all.add(apiKeys.normaliseScope(a.scope));
    }
    return [...all];
}

function build(base) {
    const scopes = scopesSupported();
    const router = express.Router();
    router.use(mcpAuthRouter({
        provider: oauth.createProvider(() => db.get()),
        issuerUrl: new URL(base),
        resourceServerUrl: new URL(oauth.resourceUrl()),
        scopesSupported: scopes,
        resourceName: 'Personal hub',
    }));
    // The plain protected-resource document too, for clients that do not use the path-aware one.
    router.use('/.well-known/oauth-protected-resource', metadataHandler({
        resource: oauth.resourceUrl(),
        authorization_servers: [new URL(base).href],
        scopes_supported: scopes,
        resource_name: 'Personal hub',
    }));
    return router;
}

function createOAuthRouter() {
    let built = null; // { base, router }
    const current = () => {
        const base = oauth.publicUrl();
        if (!built || built.base !== base) {
            try {
                built = { base, router: build(base) };
            } catch (err) {
                console.error('oauth: cannot start with HUB_PUBLIC_URL', base, '-', err.message);
                built = { base, router: null };
            }
        }
        return built.router;
    };
    // Built at startup: the SDK router creates its rate limiters, which express-rate-limit refuses to see created inside a request.
    if (oauth.isEnabled()) current();
    return (req, res, next) => {
        if (!oauth.isEnabled()) return next();
        const router = current();
        if (!router) return next();
        return router(req, res, next);
    };
}

module.exports = { createOAuthRouter, scopesSupported };
