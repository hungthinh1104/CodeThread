import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { GitSourceError } from './types.ts';

function isNonPublicIpv4(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isNonPublicIpv6(raw: string): boolean {
  const host = raw.split('%')[0]!.toLowerCase();
  if (host === '::' || host === '::1') return true;
  // IPv4-mapped IPv6 in dotted form (::ffff:a.b.c.d)
  const dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
    host,
  );
  if (dotted) {
    return isNonPublicIpv4(
      Number(dotted[1]),
      Number(dotted[2]),
      Number(dotted[3]),
    );
  }
  // IPv4-mapped IPv6 in WHATWG URL canonical hex form (::ffff:HHHH:LLLL)
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1]!, 16);
    const lo = Number.parseInt(mappedHex[2]!, 16);
    return isNonPublicIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff);
  }
  // Deprecated IPv4-compatible (::HHHH:LLLL), NAT64 (64:ff9b::), 6to4 (2002::)
  if (
    /^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host) ||
    host.startsWith('64:ff9b:') ||
    host.startsWith('2002:')
  ) {
    return true;
  }
  const firstGroup = host.split(':')[0] ?? '';
  if (firstGroup) {
    const first = Number.parseInt(firstGroup, 16);
    if (!Number.isNaN(first)) {
      // Unique Local Address fc00::/7 (0xfc00..0xfdff)
      if ((first & 0xfe00) === 0xfc00) return true;
      // Link-local fe80::/10 (0xfe80..0xfebf)
      if ((first & 0xffc0) === 0xfe80) return true;
      // Multicast ff00::/8 (0xff00..0xffff)
      if ((first & 0xff00) === 0xff00) return true;
    }
  }
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    return isNonPublicIpv4(parts[0]!, parts[1]!, parts[2]!);
  }
  if (ipVersion === 6) return isNonPublicIpv6(host);
  return false;
}

export function validateGitRemoteUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 2048 ||
    trimmed.startsWith('-') ||
    /[\s\p{Cc}]/u.test(trimmed)
  ) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL must be a valid HTTPS URL without whitespace or option prefixes.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL is not a valid URL.',
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Only HTTPS remote Git URLs are permitted.',
    );
  }
  if (parsed.username || parsed.password) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Embedded credentials in remote Git URLs are not permitted.',
    );
  }
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Loopback and private-network remote Git hosts are not permitted.',
    );
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL must include a repository path.',
    );
  }
  return parsed;
}

export async function assertPublicRemoteHost(url: URL): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isPrivateOrLoopbackHost(host)) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Loopback and private-network remote Git hosts are not permitted.',
    );
  }
  if (isIP(host) !== 0) return;
  let records: { address: string }[];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new GitSourceError(
      'GIT_FAILED',
      'Unable to resolve remote Git host.',
    );
  }
  if (
    !records.length ||
    records.some((r) => isPrivateOrLoopbackHost(r.address))
  )
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git host resolves to a loopback or private network address.',
    );
}

export function sanitizeGitErrorDetail(
  stderr: string,
  redactPaths: readonly string[],
): string {
  let text = stderr.replace(/[\r\n]+/g, ' ').trim();
  for (const pathValue of redactPaths) {
    if (!pathValue) continue;
    text = text.split(pathValue).join('<local-path>');
    const forward = pathValue.replaceAll('\\', '/');
    if (forward !== pathValue) text = text.split(forward).join('<local-path>');
  }
  // Redact any remaining Windows drive paths or Unix absolute paths.
  text = text.replace(/[A-Za-z]:[\\/][^\s'"`]+/g, '<local-path>');
  text = text.replace(
    /(^|[\s'"`])\/(?:[^\s'"`/]+\/)+[^\s'"`]*/g,
    '$1<local-path>',
  );
  return text.slice(0, 240);
}
