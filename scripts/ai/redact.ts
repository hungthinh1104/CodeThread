export interface RedactionResult {
  readonly text: string;
  readonly redacted: boolean;
}

interface RedactionRule {
  readonly pattern: RegExp;
  readonly replace:
    string | ((substring: string, ...groups: string[]) => string);
}

const RULES: readonly RedactionRule[] = [
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: '[REDACTED_PRIVATE_KEY]',
  },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: '[REDACTED_AWS_KEY]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}/g, replace: '[REDACTED_API_KEY]' },
  { pattern: /\bsk-[0-9A-Za-z_-]{16,}/g, replace: '[REDACTED_API_KEY]' },
  {
    pattern: /\bgh[pousr]_[0-9A-Za-z]{30,}/g,
    replace: '[REDACTED_GITHUB_TOKEN]',
  },
  { pattern: /\bxox[abeoprs]-[0-9A-Za-z-]{10,}/g, replace: '[REDACTED_TOKEN]' },
  {
    pattern: /\beyJ[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}/g,
    replace: '[REDACTED_JWT]',
  },
  {
    pattern: /\b(Bearer\s+)[0-9A-Za-z._~+/=-]{16,}/gi,
    replace: (_match, prefix: string) => `${prefix}[REDACTED_TOKEN]`,
  },
  {
    pattern: /([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@"'`<>]+:[^\s/@"'`<>]+@/gi,
    replace: (_match, scheme: string) => `${scheme}[REDACTED_CREDENTIALS]@`,
  },
  {
    pattern:
      /((?:\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth(?:orization)?)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*)(?:"(?:[^"\\\r\n]|\\.){4,}"|'(?:[^'\\\r\n]|\\.){4,}'|`(?:[^`\\\r\n]|\\.){4,}`)/gi,
    replace: (match: string, prefix: string) => {
      const quote = match.slice(prefix.length, prefix.length + 1);
      return `${prefix}${quote}[REDACTED]${quote}`;
    },
  },
  {
    pattern:
      /(^|[\r\n])(\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|API_KEY|ACCESS_KEY|CLIENT_SECRET)[A-Z0-9_]*\s*=\s*)([^\s"'`#;()]{4,})/g,
    replace: (_match: string, lead: string, prefix: string) =>
      `${lead}${prefix}[REDACTED]`,
  },
];

/**
 * Best-effort removal of secret-like substrings before excerpts leave the
 * process. This is a defense-in-depth filter, not a guarantee: callers must
 * still treat remote providers as an explicit disclosure decision.
 */
export function redactSecrets(text: string): RedactionResult {
  let current = text;
  for (const rule of RULES) {
    current = current.replace(rule.pattern, rule.replace as string);
  }
  return { text: current, redacted: current !== text };
}
