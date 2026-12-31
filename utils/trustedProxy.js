// Whose X-Forwarded-For the hub believes: this machine, and the Docker gateway, from which the Cloudflare tunnel arrives. Nobody else, also not the
// home network: a device there comes with its own address and could invent another to pass the limits per address by. Over IPv6 Docker would make
// a direct caller look like the gateway, so docker-compose.yml opens the port for IPv4 only.
// TRUSTED_PROXIES (addresses or networks, with commas) replaces the gateway, for a proxy that arrives from elsewhere.
const fs = require('fs');

// The default gateway from the text of /proc/net/route, or null. The address is written there as hex, last byte first.
function gatewayOf(table) {
    for (const line of table.split('\n').slice(1)) {
        const [, destination, gateway] = line.trim().split(/\s+/);
        if (destination === '00000000' && /^[0-9A-F]{8}$/i.test(gateway) && !/^0+$/.test(gateway)) return [...Buffer.from(gateway, 'hex')].reverse().join('.');
    }
    return null;
}

function trustedProxies(env = process.env, read = (f) => fs.readFileSync(f, 'utf8'), inDocker = fs.existsSync('/.dockerenv')) {
    const own = String(env.TRUSTED_PROXIES || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (own.length) return ['loopback', ...own];
    let gateway = null;
    // Outside a container the gateway is the router
    if (inDocker) try { gateway = gatewayOf(read('/proc/net/route')); } catch (err) { /* only this machine then */ }
    return ['loopback', ...(gateway ? [gateway] : [])];
}

module.exports = { trustedProxies, gatewayOf };
