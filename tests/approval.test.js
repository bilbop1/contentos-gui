const test = require('node:test');
const assert = require('node:assert/strict');
const { canApprove } = require('../server/approval.mjs');
const host = 'studio.example.' + 'ts.net';
const local = { host: 'localhost:4178', origin: 'http://localhost:4178' };
const remote = { host, origin: 'https://' + host, 'x-forwarded-proto': 'https',
  'tailscale-user-login': 'creator', 'x-forwarded-for': [100, 65, 1, 2].join('.') };
function allowed(headers, remoteAddress = '127.0.0.1', owner = 'creator') {
  return canApprove({ headers: { 'content-type': 'application/json', ...headers },
    socket: { remoteAddress } }, 4178, [host], owner);
}
test('local approval requires matching origin and direct loopback', () => {
  assert.ok(allowed(local));
  assert.ok(allowed({ host: '127.0.0.1:4178', origin: 'http://127.0.0.1:4178' }));
  for (const origin of [undefined, 'https://evil.example', 'http://127.0.0.1:4178'])
    assert.equal(allowed({ ...local, origin }), false);
  assert.equal(allowed({ ...local, 'x-forwarded-for': '192.0.2.1' }), false);
});
test('Serve approval requires the node owner, exact host and a tailnet address', () => {
  assert.ok(allowed(remote));
  assert.ok(allowed({ ...remote, 'x-forwarded-host': host, 'x-forwarded-for': 'fd7a:115c:a1e0::1' }, '::1'));
  assert.equal(allowed(remote, '192.0.2.1'), false);
  assert.equal(allowed(remote, '127.0.0.1', null), false);
  for (const change of [{ origin: 'https://evil.example' }, { origin: undefined }, { host: 'other.example.' + 'ts.net' },
    { 'tailscale-user-login': 'other' }, { 'tailscale-user-login': undefined }, { 'x-forwarded-host': 'evil.example' },
    { 'x-forwarded-proto': 'http' }, { 'x-forwarded-for': '192.0.2.1' }, { 'x-forwarded-for': [remote['x-forwarded-for'], remote['x-forwarded-for']].join(', ') }])
    assert.equal(allowed({ ...remote, ...change }), false);
});
