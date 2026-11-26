// Guards a route with an API key: `Authorization: Bearer pak_...` or `x-api-key: pak_...`.
//   router.get('/get', requireScope('attendance:read'), handler)
const db = require('../db');
const apiKeys = require('../services/apiKeys');
const keyLimits = require('./keyLimits');

const tooMany = (res, seconds, message) => {
    res.set('Retry-After', String(seconds));
    return res.status(429).json({ error: 'Too many requests', message });
};

function extractKey(req) {
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    return (m ? m[1] : req.get('x-api-key') || '').trim();
}

function requireScope(scope) {
    return (req, res, next) => {
        const token = extractKey(req);
        if (!token) {
            return res.status(401).json({ error: 'Unauthorized', message: 'An API key is required' });
        }
        const waitIp = keyLimits.blockedFor(req.ip);
        if (waitIp) return tooMany(res, waitIp, 'Too many invalid API keys from this address. Try again later.');
        let key;
        try {
            key = apiKeys.verify(db.get(), token);
        } catch (err) {
            return res.status(503).json({ error: 'Unavailable', message: 'Key store unavailable' });
        }
        if (!key) {
            keyLimits.recordFailure(req.ip);
            return res.status(401).json({ error: 'Unauthorized', message: 'Invalid or revoked API key' });
        }
        if (scope && !apiKeys.hasScope(key.scopes, scope)) {
            return res.status(403).json({ error: 'Forbidden', message: `This key lacks the "${scope}" scope` });
        }
        const waitKey = keyLimits.takeKeyCall(key.id);
        if (waitKey) return tooMany(res, waitKey, 'This API key has made too many calls. Try again later.');
        req.apiKey = key;
        next();
    };
}

// Any live key, whatever its scopes. The route then decides per request what the key may do.
const requireKey = () => requireScope(null);

// /hub/mcp only: a live pak_ key, or an OAuth access token (hat_, services/oauth.js) when OAuth is on. The token becomes a
// key-shaped object, so the route, the per-key limit and the audit log need nothing else. A 401 (or any other refusal)
// carries the WWW-Authenticate header that points MCP clients at the OAuth metadata. REST routes never take hat_ tokens.
function requireMcpKey() {
    const keyCheck = requireKey();
    return (req, res, next) => {
        const oauth = require('../services/oauth');
        if (!oauth.isEnabled()) return keyCheck(req, res, next);
        const challenge = (error, description) => {
            let header = 'Bearer';
            if (error) header += ` error="${error}", error_description="${description}",`;
            res.set('WWW-Authenticate', `${header} resource_metadata="${oauth.resourceMetadataUrl()}"`);
        };
        const token = extractKey(req);
        if (!token.startsWith(oauth.ACCESS_PREFIX)) {
            // Set before the key check and taken off again when it lets the request through.
            challenge(token ? 'invalid_token' : null, 'Invalid or revoked API key');
            return keyCheck(req, res, (err) => {
                res.removeHeader('WWW-Authenticate');
                next(err);
            });
        }
        const waitIp = keyLimits.blockedFor(req.ip);
        if (waitIp) return tooMany(res, waitIp, 'Too many invalid API keys from this address. Try again later.');
        let key;
        try {
            key = oauth.keyForAccessToken(db.get(), token);
        } catch (err) {
            return res.status(503).json({ error: 'Unavailable', message: 'Key store unavailable' });
        }
        if (!key) {
            keyLimits.recordFailure(req.ip);
            challenge('invalid_token', 'Invalid, expired or revoked access token');
            return res.status(401).json({ error: 'Unauthorized', message: 'Invalid, expired or revoked access token' });
        }
        const waitKey = keyLimits.takeKeyCall(key.id);
        if (waitKey) return tooMany(res, waitKey, 'This app has made too many calls. Try again later.');
        req.apiKey = key;
        next();
    };
}

module.exports = { requireScope, requireKey, requireMcpKey, extractKey };
