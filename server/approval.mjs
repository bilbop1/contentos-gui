import { BlockList, isIP } from 'node:net';
import { execFileSync } from 'node:child_process';

const tailnet = new BlockList();
// RFC 6598 shared address space.
tailnet.addSubnet([100, 64, 0, 0].join('.'), 10);
tailnet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

// Only the account owning this Serve node can approve. Tagged nodes fail closed.
export function serveOwner(hosts) {
  if (!hosts.length) return;
  try {
    const { Self, User } = JSON.parse(execFileSync('tailscale', ['status', '--json'], {
      windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    }));
    if (hosts.includes(Self.DNSName.replace(/\.$/, '')) && !Self.Tags?.length)
      return User[Self.UserID]?.LoginName;
  } catch { /* Local approvals still work without Tailscale. */ }
}

export function canApprove(req, port, hosts, owner) {
  const h = req.headers, { host, origin } = h;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      h['content-type']?.split(';')[0] !== 'application/json' || 'forwarded' in h) return false;
  if (host === '127.0.0.1:' + port || host === 'localhost:' + port)
    return origin === 'http://' + host && !Object.keys(h).some(k => /^(x-forwarded-|tailscale-)/.test(k));
  const ip = h['x-forwarded-for'];
  return !!owner && hosts.includes(host) && origin === 'https://' + host &&
    h['x-forwarded-proto'] === 'https' && (!('x-forwarded-host' in h) || h['x-forwarded-host'] === host) &&
    h['tailscale-user-login'] === owner && !!isIP(ip) && !ip.includes('%') &&
    tailnet.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
