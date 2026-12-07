import { memo, useEffect, useMemo, useRef } from 'react';

type Props = {
  text: string;
  startLine: number;
  focusable?: boolean;
  highlightStartLine?: number;
  highlightEndLine?: number;
};

export const CodeExcerpt = memo(function CodeExcerpt({
  text,
  startLine,
  focusable = false,
  highlightStartLine,
  highlightEndLine,
}: Props) {
  const containerRef = useRef<HTMLPreElement | null>(null);
  const lines = useMemo(
    () => (text.length ? text.split(/\r\n|\r|\n|\u2028|\u2029/) : ['']),
    [text],
  );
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
        return (
          <span
            className={`code-line${highlighted ? ' is-highlighted' : ''}`}
            key={`${lineNumber}-${index}`}
          >
            <span className="code-gutter" aria-hidden="true">
              {lineNumber}
            </span>
            <span className="code-content">{line || ' '}</span>
          </span>
        );
      })}
    </pre>
  );
});
