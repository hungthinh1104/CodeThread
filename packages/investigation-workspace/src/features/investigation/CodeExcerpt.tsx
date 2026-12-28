import { Fragment, memo, useEffect, useMemo, useRef } from 'react';
import type { LineCallLens } from './source-lenses.ts';
import { tokenizeCodeLines } from './syntax-highlight.ts';

type Props = {
  text: string;
  startLine: number;
  focusable?: boolean;
  highlightStartLine?: number;
  highlightEndLine?: number;
  lineLenses?: ReadonlyMap<number, readonly LineCallLens[]>;
};

export const CodeExcerpt = memo(function CodeExcerpt({
  text,
  startLine,
  focusable = false,
  highlightStartLine,
  highlightEndLine,
  lineLenses,
}: Props) {
  const containerRef = useRef<HTMLPreElement | null>(null);
  const lines = useMemo(
    () => (text.length ? text.split(/\r\n|\r|\n|\u2028|\u2029/) : ['']),
    [text],
  );
  const tokenizedLines = useMemo(() => tokenizeCodeLines(lines), [lines]);
  const maxLineNumber = startLine + lines.length - 1;
  const gutterWidth = Math.min(6, Math.max(2, String(maxLineNumber).length));

  useEffect(() => {
    if (highlightStartLine === undefined || lines.length <= 24) return;
    const highlightedEl = containerRef.current?.querySelector<HTMLElement>(
      '.code-line.is-highlighted',
    );
    if (!highlightedEl) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    highlightedEl.scrollIntoView({
      block: 'center',
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, [highlightStartLine, highlightEndLine, startLine, lines.length]);

  return (
    <pre
      ref={containerRef}
      className={`evidence-text gutter-ch-${gutterWidth}`}
      tabIndex={focusable ? 0 : undefined}
    >
      {lines.map((line, index) => {
        const lineNumber = startLine + index;
        const highlighted =
          highlightStartLine !== undefined &&
          highlightEndLine !== undefined &&
          lineNumber >= highlightStartLine &&
          lineNumber <= highlightEndLine;
        const lenses = lineLenses?.get(lineNumber);
        const tokens = tokenizedLines?.[index];
        return (
          <span
            className={`code-line${highlighted ? ' is-highlighted' : ''}${lenses?.length ? ' has-lenses' : ''}`}
            key={`${lineNumber}-${index}`}
          >
            <span className="code-gutter" aria-hidden="true">
              {lineNumber}
            </span>
            <span className="code-content">
              {!line
                ? ' '
                : tokens && tokens.length > 0
                  ? tokens.map((token, tokenIndex) =>
                      token.kind === 'plain' ? (
                        <Fragment key={tokenIndex}>{token.text}</Fragment>
                      ) : (
                        <span key={tokenIndex} className={`tok-${token.kind}`}>
                          {token.text}
                        </span>
                      ),
                    )
                  : line}
              {lenses?.length ? (
                <span className="code-lenses">
                  {lenses.map((lens) => (
                    <button
                      key={lens.key}
                      type="button"
                      className={`code-lens-btn lens-${lens.status} lens-${lens.kind}`}
                      title={lens.title}
                      onClick={(event) => lens.onActivate(event.currentTarget)}
                    >
                      {lens.label}
                    </button>
                  ))}
                </span>
              ) : null}
            </span>
          </span>
        );
      })}
    </pre>
  );
});
