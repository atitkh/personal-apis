// utils/trustedProxy.js: only the tunnel may say who is calling.
const express = require('express');
const { trustedProxies, gatewayOf } = require('../utils/trustedProxy');

const TABLE = 'Iface\tDestination\tGateway \tFlags\neth0\t00000000\t010017AC\t0003\neth0\t000017AC\t00000000\t0001\n';
const trusts = (list) => { const app = express(); app.set('trust proxy', list); return (ip) => app.get('trust proxy fn')(ip, 0); };

test('the gateway is read from the routes', () => {
    expect(gatewayOf(TABLE)).toBe('172.23.0.1');
    expect(gatewayOf('Iface\tDestination\tGateway\neth0\t000017AC\t00000000\n')).toBeNull();
});
test('in Docker: this machine and the gateway, not the neighbours nor the home network', () => {
    const trusted = trusts(trustedProxies({}, () => TABLE, true));
    expect(['127.0.0.1', '::1', '172.23.0.1', '::ffff:172.23.0.1'].map(trusted)).toEqual([true, true, true, true]);
    expect(['172.23.0.2', '192.168.1.20', '10.0.0.8', '::ffff:10.0.0.8', 'fd00::8', 'fe80::8', '203.0.113.7'].map(trusted)).toEqual(Array(7).fill(false));
});
test('elsewhere, or without routes: only this machine; TRUSTED_PROXIES replaces the gateway', () => {
    expect(trustedProxies({}, () => TABLE, false)).toEqual(['loopback']);
    expect(trustedProxies({}, () => { throw new Error('no file'); }, true)).toEqual(['loopback']);
    expect(trustedProxies({ TRUSTED_PROXIES: '10.0.0.5, 10.1.0.0/16' }, () => TABLE, true)).toEqual(['loopback', '10.0.0.5', '10.1.0.0/16']);
});
