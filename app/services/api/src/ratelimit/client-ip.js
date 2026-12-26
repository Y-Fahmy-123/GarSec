import { isIP } from "node:net";

// The key a client is counted under. `req.ip` is the connecting address unless
// that is a trusted proxy (see `trustedProxies` in app.js), so a client can't
// choose it with a header (T-TEN-04).
export function clientKey(req) {
  let ip = String(isIP(req.ip ?? "") ? req.ip : req.socket.remoteAddress).split("%")[0].toLowerCase();
  if (ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (isIP(ip) !== 6) return ip;
  // One IPv6 customer holds at least a /64, so single addresses are free to rotate.
  const [head, tail = ""] = ip.split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail.split(":").filter(Boolean);
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}
