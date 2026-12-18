const net = require('net');

/**
 * Normalizes IPv4-mapped IPv6 addresses (e.g. ::ffff:203.0.113.5 -> 203.0.113.5).
 */
const normalizeIp = (rawIp) => {
  if (!rawIp) return '';
  let ip = String(rawIp).trim();
  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip;
};

const getClientIp = (req) => {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (forwarded) {
    return normalizeIp(forwarded);
  }
  return normalizeIp(req.ip || req.socket?.remoteAddress || '');
};

const isLoopbackIp = (ip) => {
  const norm = normalizeIp(ip);
  return norm === '127.0.0.1' || norm === '::1';
};

/**
 * Checks whether clientIp matches a comma-separated list of IPs, CIDRs, or wildcard `*`.
 */
const isIpAllowed = (clientIp, allowedPublicIps) => {
  const normClient = normalizeIp(clientIp);
  if (!normClient || !allowedPublicIps) return false;

  const tokens = String(allowedPublicIps)
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length === 0) return false;
  if (tokens.includes('*')) return true;

  const clientFamily = net.isIP(normClient);
  if (!clientFamily) return false;

  const blockList = new net.BlockList();

  for (const token of tokens) {
    if (token.includes('/')) {
      const [networkRaw, prefixRaw] = token.split('/');
      const network = normalizeIp(networkRaw);
      const prefix = Number(prefixRaw);
      const family = net.isIP(network);
      if (family === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        blockList.addSubnet(network, prefix, 'ipv4');
      } else if (family === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        blockList.addSubnet(network, prefix, 'ipv6');
      }
    } else {
      const addr = normalizeIp(token);
      if (addr === normClient) return true;
      const family = net.isIP(addr);
      if (family === 4) blockList.addAddress(addr, 'ipv4');
      else if (family === 6) blockList.addAddress(addr, 'ipv6');
    }
  }

  return blockList.check(normClient, clientFamily === 4 ? 'ipv4' : 'ipv6');
};

module.exports = { normalizeIp, getClientIp, isLoopbackIp, isIpAllowed };
