type Props = {
  text: string;
  startLine: number;
  focusable?: boolean;
  highlightStartLine?: number;
  highlightEndLine?: number;
};

export function CodeExcerpt({
  text,
  startLine,
  focusable = false,
  highlightStartLine,
  highlightEndLine,
}: Props) {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.length ? normalized.split('\n') : [''];
  const maxLineNumber = startLine + lines.length - 1;
  const gutterWidth = Math.min(6, Math.max(2, String(maxLineNumber).length));

  return (
    <pre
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
}
