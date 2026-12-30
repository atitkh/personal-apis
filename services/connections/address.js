// The address of an app in the house. Private addresses are allowed here, unlike elsewhere in the hub, and http only for them: the token goes over
// it. The name is looked up again at every connect and only an address that passes is used, so a name cannot move to another one in between.
const dns = require('dns');
const net = require('net');
const { HubError } = require('../errors');

const bad = (code, message) => Object.assign(new HubError(400, code, message), { extra: { field: 'address' } });
const HTTP_PUBLIC = 'http is only for an address inside your network, because the token goes over it. Use https.';

const listOf = (...nets) => {
    const list = new net.BlockList();
    for (const n of nets) { const [ip, bits] = n.split('/'); list.addSubnet(ip, Number(bits), net.isIPv6(ip) ? 'ipv6' : 'ipv4'); }
    return list;
};
const PRIVATE = listOf('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '100.64.0.0/10', '::1/128', 'fc00::/7');
const NEVER_V4 = listOf('0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/3'); // link-local holds the metadata services of clouds
const NEVER_V6 = listOf('::/128', '::ffff:0:0/96', '64:ff9b::/96', 'fe80::/10', 'ff00::/8');
// Two lists: in one, the rule for IPv4 written as IPv6 could match every IPv4 address
const inList = (list, ip) => list.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
const never = (ip) => inList(net.isIPv4(ip) ? NEVER_V4 : NEVER_V6, ip);
// The internet only: no private, reserved or documentation address, and no IPv6 one that carries an IPv4 one inside
const RESERVED_V4 = listOf('192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24');
const GLOBAL_V6 = listOf('2000::/3');
const RESERVED_V6 = listOf('2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20');
const isPublic = (ip) => !never(ip) && !inList(PRIVATE, ip) && (net.isIPv4(ip) ? !inList(RESERVED_V4, ip) : inList(GLOBAL_V6, ip) && !inList(RESERVED_V6, ip));
const fits = (ip, secure) => !never(ip) && (secure || inList(PRIVATE, ip));

const hostOf = (u) => u.hostname.replace(/^\[|\]$/g, '');
const secureOf = (u) => u.protocol === 'https:';

// The address to store: no user name, query or slash at the end.
async function clean(v) {
    let u;
    try { u = new URL(String(v || '').trim()); } catch (e) { throw bad('bad_address', 'The address must be a full one, like http://192.168.1.10:8123.'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw bad('bad_address', 'The address must start with http:// or https://.');
    if (u.username || u.password || u.search || u.hash || u.href.length > 300) throw bad('bad_address', 'Only the address itself, without a user name or anything after a ? or #.');
    const host = hostOf(u);
    let ips = [host];
    // A name that is not found now may be found later; connecting checks it again
    if (!net.isIP(host)) ips = (await dns.promises.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (ips.some(never)) throw bad('bad_address', 'That address is not allowed.');
    if (!ips.every((ip) => fits(ip, secureOf(u)))) throw bad('http_public', HTTP_PUBLIC);
    return u.origin + u.pathname.replace(/\/+$/, '');
}

// For http.request: fails unless every address of the name is allowed. A plain IP address is never looked up, so guard() checks that one itself.
function guard(address, { publicOnly = false } = {}) {
    const u = new URL(address);
    const allowed = (ip, secure) => (publicOnly ? isPublic(ip) : fits(ip, secure));
    const refuse = () => Object.assign(new Error('address_refused'), { code: 'address_refused' });
    if (net.isIP(hostOf(u)) && !allowed(hostOf(u), secureOf(u))) throw refuse();
    return (host, options, done) => dns.lookup(host, { ...options, all: true }, (err, found) => {
        if (err) return done(err);
        if (!found.length || !found.every((a) => allowed(a.address, secureOf(u)))) return done(refuse());
        return options.all ? done(null, found) : done(null, found[0].address, found[0].family);
    });
}

module.exports = { clean, guard, isPublic };
