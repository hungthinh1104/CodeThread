export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'type'
  | 'literal'
  | 'decorator';

export interface SyntaxToken {
  readonly kind: SyntaxTokenKind;
  readonly text: string;
}

const MAX_HIGHLIGHT_CHARS = 120_000;
const MAX_HIGHLIGHT_LINES = 3_000;

const KEYWORDS = new Set([
  'abstract',
  'as',
  'asserts',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'namespace',
  'new',
  'of',
  'override',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'try',
  'type',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const LITERALS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'NaN',
  'Infinity',
]);

const BUILTIN_TYPES = new Set([
  'any',
  'bigint',
  'boolean',
  'never',
  'number',
  'object',
  'string',
  'symbol',
  'unknown',
]);

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || isIdentStart(ch);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function classifyWord(word: string): SyntaxTokenKind {
  if (KEYWORDS.has(word)) return 'keyword';
  if (LITERALS.has(word)) return 'literal';
  if (BUILTIN_TYPES.has(word)) return 'type';
  // PascalCase identifiers (e.g. CodeSymbol, Promise) but not ALL_CAPS constants.
  if (/^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(word)) return 'type';
  return 'plain';
}

function pushToken(out: SyntaxToken[], kind: SyntaxTokenKind, text: string) {
  if (!text) return;
  const last = out.at(-1);
  if (last && last.kind === kind) {
    out[out.length - 1] = { kind, text: last.text + text };
  } else {
    out.push({ kind, text });
  }
}

interface ScanState {
  inBlockComment: boolean;
  templateBraces: number[];
  inTemplateString: boolean;
}

function scanQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function scanNumber(line: string, start: number): number {
  let i = start;
  if (line[i] === '0' && i + 1 < line.length && /[xXbBoO]/.test(line[i + 1]!)) {
    i += 2;
    while (i < line.length && /[0-9a-fA-F_]/.test(line[i]!)) i += 1;
    if (line[i] === 'n') i += 1;
    return i;
  }
  while (i < line.length && (isDigit(line[i]!) || line[i] === '_')) i += 1;
  if (line[i] === '.' && i + 1 < line.length && isDigit(line[i + 1]!)) {
    i += 1;
    while (i < line.length && (isDigit(line[i]!) || line[i] === '_')) i += 1;
  }
  if ((line[i] === 'e' || line[i] === 'E') && i + 1 < line.length) {
    let exp = i + 1;
    if (line[exp] === '+' || line[exp] === '-') exp += 1;
    if (exp < line.length && isDigit(line[exp]!)) {
      i = exp;
      while (i < line.length && (isDigit(line[i]!) || line[i] === '_')) i += 1;
    }
  }
  if (line[i] === 'n') i += 1;
  return i;
}

function tokenizeSingleLine(line: string, state: ScanState): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i));
        return tokens;
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2));
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    if (state.inTemplateString) {
      let j = i;
      while (j < len) {
        const ch = line[j]!;
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === '`') {
          pushToken(tokens, 'string', line.slice(i, j + 1));
          state.inTemplateString = false;
          i = j + 1;
          break;
        }
        if (ch === '$' && line[j + 1] === '{') {
          pushToken(tokens, 'string', line.slice(i, j));
          pushToken(tokens, 'plain', '${');
          state.inTemplateString = false;
          state.templateBraces.push(1);
          i = j + 2;
          break;
        }
        j += 1;
      }
      if (j >= len && state.inTemplateString) {
        pushToken(tokens, 'string', line.slice(i));
        return tokens;
      }
      continue;
    }

    const ch = line[i]!;
    const next = line[i + 1];

    if (ch === '/' && next === '/') {
      pushToken(tokens, 'comment', line.slice(i));
      return tokens;
    }
    if (ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i));
        state.inBlockComment = true;
        return tokens;
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const end = scanQuoted(line, i, ch);
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '`') {
      pushToken(tokens, 'string', '`');
      state.inTemplateString = true;
      i += 1;
      continue;
    }
    if (state.templateBraces.length > 0) {
      if (ch === '{') {
        state.templateBraces[state.templateBraces.length - 1]! += 1;
        pushToken(tokens, 'plain', ch);
        i += 1;
        continue;
      }
      if (ch === '}') {
        const remaining =
          state.templateBraces[state.templateBraces.length - 1]! - 1;
        pushToken(tokens, 'plain', ch);
        i += 1;
        if (remaining === 0) {
          state.templateBraces.pop();
          state.inTemplateString = true;
        } else {
          state.templateBraces[state.templateBraces.length - 1] = remaining;
        }
        continue;
      }
    }
    if (ch === '@' && next && isIdentStart(next)) {
      let end = i + 2;
      while (end < len && isIdentPart(line[end]!)) end += 1;
      pushToken(tokens, 'decorator', line.slice(i, end));
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      const end = scanNumber(line, i);
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < len && isIdentPart(line[end]!)) end += 1;
      const word = line.slice(i, end);
      pushToken(tokens, classifyWord(word), word);
      i = end;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }

  return tokens;
}

/**
 * Tokenizes TypeScript/JavaScript source lines into Warm Graphite syntax roles
 * without mutating a single character. Returns `null` for oversized inputs so
 * callers fall back to plain text without delaying rendering.
 */
export function tokenizeCodeLines(
  lines: readonly string[],
): readonly (readonly SyntaxToken[])[] | null {
  if (lines.length > MAX_HIGHLIGHT_LINES) return null;
  let totalChars = 0;
  for (const line of lines) {
    totalChars += line.length;
    if (totalChars > MAX_HIGHLIGHT_CHARS) return null;
  }
  const state: ScanState = {
    inBlockComment: false,
    templateBraces: [],
    inTemplateString: false,
  };
  return lines.map((line) => tokenizeSingleLine(line, state));
}
