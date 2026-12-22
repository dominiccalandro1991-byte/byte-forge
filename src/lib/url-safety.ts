// SSRF guard for server-side HTTP probes (edge-latency-matrix).
const BLOCKED_HOSTNAME_PATTERNS: ReadonlyArray<RegExp> = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
];

function parseIpv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value >>> 0;
}

function inIpv4Cidr(ip: number, network: string, prefixLen: number): boolean {
  const net = parseIpv4(network);
  if (net === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ip & mask) >>> 0 === (net & mask) >>> 0;
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "This" network / unspecified
  ["10.0.0.0", 8], // RFC1918 private
  ["100.64.0.0", 10], // CGNAT (RFC6598)
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local / cloud metadata
  ["172.16.0.0", 12], // RFC1918 private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // RFC1918 private
  ["198.18.0.0", 15], // Benchmarking
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved & broadcast
];

function isBlockedIpv4(ip: number): boolean {
  return BLOCKED_IPV4_CIDRS.some(([network, prefix]) => inIpv4Cidr(ip, network, prefix));
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const stripped =
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  if (!stripped.includes(":")) return null;

  // Strip zone ID if present (e.g., fe80::1%eth0)
  const zoneIdx = stripped.indexOf("%");
  const clean = zoneIdx >= 0 ? stripped.slice(0, zoneIdx) : stripped;

  const doubleColonParts = clean.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (seg: string): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (tok.includes(".")) {
        // Dotted-quad IPv4 suffix allowed only as the final token
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const full = parseSegmentList(doubleColonParts[0] ?? "");
    return full && full.length === 8 ? full : null;
  }

  const left = parseSegmentList(doubleColonParts[0] ?? "");
  const right = parseSegmentList(doubleColonParts[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(hextets: number[]): boolean {
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = hextets;
  const firstSixZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;
  const embeddedIpv4 = ((h6 << 16) | h7) >>> 0;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (firstSixZero && h6 === 0 && (h7 === 0 || h7 === 1)) return true;

  // ::/96 deprecated IPv4-compatible addresses
  if (firstSixZero) return isBlockedIpv4(embeddedIpv4);

  // ::ffff:0:0/96 IPv4-mapped IPv6 addresses (covers both dotted and hex forms)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isBlockedIpv4(embeddedIpv4);
  }

  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isBlockedIpv4(embeddedIpv4);
    if (h2 === 1) return true;
  }

  // fc00::/7 (Unique Local Address)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local)
  if ((h0 & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isSafePublicHttpUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "invalid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "unsupported protocol" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials in URL disallowed" };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { ok: false, reason: "missing hostname" };
  }

  for (const pattern of BLOCKED_HOSTNAME_PATTERNS) {
    if (pattern.test(hostname)) {
      return { ok: false, reason: "private or loopback host blocked" };
    }
  }

  const ipv4 = parseIpv4(hostname);
  if (ipv4 !== null && isBlockedIpv4(ipv4)) {
    return { ok: false, reason: "private or loopback host blocked" };
  }

  const ipv6 = parseIpv6Hextets(hostname);
  if (ipv6 !== null && isBlockedIpv6(ipv6)) {
    return { ok: false, reason: "private or loopback host blocked" };
  }

  // Reject unparsed bracketed literals or IPv6-like malformed hostnames
  if (hostname.includes(":") || hostname.includes("[") || hostname.includes("]")) {
    if (ipv6 === null) {
      return { ok: false, reason: "invalid IP literal blocked" };
    }
  }

  return { ok: true, url: parsed };
}
