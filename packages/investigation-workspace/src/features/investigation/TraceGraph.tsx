import { useRef, useState } from 'react';
import { useI18n, type Messages } from '../shared/i18n/index.tsx';
import {
  computeLayeredLayout,
  edgePath,
  NODE_HEIGHT,
  NODE_WIDTH,
  truncateLabel,
} from './trace-graph-layout.ts';
import type { CodeSymbol, GraphProjection } from './types.ts';

type Props = {
  graph: GraphProjection['graph'];
  rootSymbolId?: string | null;
  depth?: 1 | 2;
  onDepthChange?: (depth: 1 | 2) => void;
  onFollowSymbol?: (symbol: CodeSymbol) => void;
  onInspectEdge?: (evidenceId: string, relationId: string) => void;
};

function columnLabel(m: Messages, layer: number): string {
  if (layer <= -2) return m.comprehension.colUpstream2;
  if (layer === -1) return m.comprehension.colCallers;
  if (layer === 0) return m.comprehension.colActive;
  if (layer === 1) return m.comprehension.colCallees;
  return m.comprehension.colDownstream2;
}

export function TraceGraph({
  graph,
  rootSymbolId,
  depth,
  onDepthChange,
  onFollowSymbol,
  onInspectEdge,
}: Props) {
  const { m } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="trace-graph-disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{open ? m.trace.hideDiagram : m.trace.showDiagram}</summary>
      {open ? (
        <TraceDiagram
          graph={graph}
          rootSymbolId={rootSymbolId}
          depth={depth}
          onDepthChange={onDepthChange}
          onFollowSymbol={onFollowSymbol}
          onInspectEdge={onInspectEdge}
        />
      ) : null}
    </details>
  );
}

function TraceDiagram({
  graph,
  rootSymbolId,
  depth,
  onDepthChange,
  onFollowSymbol,
  onInspectEdge,
}: Props) {
  const { m, format } = useI18n();
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const symbols = graph.symbols;
  if (!symbols.length) return null;
  const { columns, positions, visibleRelations, width, height } =
    computeLayeredLayout(graph, rootSymbolId);
  if (!visibleRelations.length) {
    return (
      <section
        className="trace-graph-section"
        aria-labelledby="trace-graph-heading"
      >
        <h3 id="trace-graph-heading">{m.trace.diagramHeading}</h3>
        <p className="muted small">{m.trace.diagramEmpty}</p>
      </section>
    );
  }
  const clampScale = (value: number) =>
    Math.round(Math.min(1.5, Math.max(0.5, value)) * 100) / 100;
  const zoomPercent = Math.round(zoomScale * 100);
  const scaledWidth = Math.max(1, Math.round(width * zoomScale));
  const scaledHeight = Math.max(1, Math.round(height * zoomScale));
  const fitToContainer = () => {
    const available = scrollRef.current?.clientWidth ?? 0;
    if (available <= 0 || width <= 0) {
      setZoomScale(1);
      return;
    }
    setZoomScale(clampScale(Math.min(1, (available - 16) / width)));
  };
  const hasFocus = hoveredNodeId !== null || hoveredEdgeId !== null;
  const focusedNodeIds = new Set<string>();
  const focusedEdgeIds = new Set<string>();
  if (hoveredNodeId) {
    focusedNodeIds.add(hoveredNodeId);
    for (const rel of visibleRelations) {
      const targetId = rel.resolution.targetId;
      if (rel.sourceSymbolId === hoveredNodeId || targetId === hoveredNodeId) {
        focusedEdgeIds.add(rel.id);
        focusedNodeIds.add(rel.sourceSymbolId);
        if (targetId) focusedNodeIds.add(targetId);
      }
    }
  } else if (hoveredEdgeId) {
    focusedEdgeIds.add(hoveredEdgeId);
    const rel = visibleRelations.find((item) => item.id === hoveredEdgeId);
    if (rel) {
      focusedNodeIds.add(rel.sourceSymbolId);
      if (rel.resolution.targetId) focusedNodeIds.add(rel.resolution.targetId);
    }
  }
  const nameById = new Map(symbols.map((symbol) => [symbol.id, symbol.name]));
  return (
    <section
      className="trace-graph-section"
      aria-labelledby="trace-graph-heading"
    >
      <div className="trace-graph-header">
        <div>
          <h3 id="trace-graph-heading">{m.trace.diagramHeading}</h3>
          <p className="muted small">{m.comprehension.graphHoverHint}</p>
        </div>
        <div className="trace-graph-controls">
          {depth && onDepthChange ? (
            <div
              className="segmented-control"
              role="group"
              aria-label={m.comprehension.diagramDepthLabel}
            >
              <button
                type="button"
                className={`segment-btn${depth === 1 ? ' is-active' : ''}`}
                aria-pressed={depth === 1}
                onClick={() => onDepthChange(1)}
              >
                {m.comprehension.depthDirect}
              </button>
              <button
                type="button"
                className={`segment-btn${depth === 2 ? ' is-active' : ''}`}
                aria-pressed={depth === 2}
                onClick={() => onDepthChange(2)}
              >
                {m.comprehension.depthExpanded}
              </button>
            </div>
          ) : null}
          <div
            className="segmented-control trace-zoom-controls"
            role="group"
            aria-label={m.comprehension.diagramZoomLabel}
          >
            <button
              type="button"
              className="segment-btn"
              aria-label={m.comprehension.diagramZoomOut}
              title={m.comprehension.diagramZoomOut}
              disabled={zoomScale <= 0.5}
              onClick={() => setZoomScale((s) => clampScale(s - 0.15))}
            >
              −
            </button>
            <button
              type="button"
              className="segment-btn"
              aria-label={m.comprehension.diagramZoomReset}
              title={m.comprehension.diagramZoomReset}
              onClick={() => setZoomScale(1)}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="segment-btn"
              aria-label={m.comprehension.diagramZoomIn}
              title={m.comprehension.diagramZoomIn}
              disabled={zoomScale >= 1.5}
              onClick={() => setZoomScale((s) => clampScale(s + 0.15))}
            >
              +
            </button>
            <button
              type="button"
              className="segment-btn"
              title={m.comprehension.diagramZoomFitTitle}
              onClick={fitToContainer}
            >
              {m.comprehension.diagramZoomFit}
            </button>
          </div>
          <div className="trace-graph-legend" aria-hidden="true">
            <span className="legend-item legend-calls">CALLS</span>
            <span className="legend-item legend-references">REFERENCES</span>
            <span className="legend-item legend-root">
              {m.trace.diagramActiveRoot}
            </span>
          </div>
        </div>
      </div>
      <p className="trace-graph-scroll-hint muted small">
        {m.trace.diagramScrollHint}
      </p>
      <div
        ref={scrollRef}
        className="trace-graph-scroll"
        role="region"
        tabIndex={0}
        aria-label="Scrollable relationship diagram"
      >
        <svg
          className="trace-graph"
          role="group"
          aria-label={`Bounded graph with ${symbols.length} returned symbols and ${visibleRelations.length} exact returned relationships.`}
          width={scaledWidth}
          height={scaledHeight}
          viewBox={`0 0 ${width} ${height}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <marker
              id="trace-arrow"
              markerWidth="8"
              markerHeight="8"
              refX="8"
              refY="4"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--ct-accent)" />
            </marker>
            <marker
              id="trace-arrow-calls"
              markerWidth="8"
              markerHeight="8"
              refX="8"
              refY="4"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--ct-calls)" />
            </marker>
            <marker
              id="trace-arrow-references"
              markerWidth="8"
              markerHeight="8"
              refX="8"
              refY="4"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--ct-references)" />
            </marker>
            {symbols.map((symbol, index) => {
              const point = positions.get(symbol.id);
              if (!point) return null;
              return (
                <clipPath key={symbol.id} id={`trace-node-clip-${index}`}>
                  <rect
                    x={point.x + 4}
                    y={point.y + 4}
                    width={NODE_WIDTH - 8}
                    height={NODE_HEIGHT - 8}
                  />
                </clipPath>
              );
            })}
          </defs>
          {columns.map((col) => (
            <text
              key={col.layer}
              x={col.x + 2}
              y={20}
              className={`trace-col-label${col.layer === 0 ? ' is-root-col' : ''}`}
            >
              {columnLabel(m, col.layer)}
            </text>
          ))}
          {visibleRelations.map((relation) => {
            const source = positions.get(relation.sourceSymbolId);
            const targetId = relation.resolution.targetId;
            if (targetId === null) return null;
            const target = positions.get(targetId);
            if (!source || !target) return null;
            const markerId =
              relation.kind === 'calls'
                ? 'trace-arrow-calls'
                : relation.kind === 'references'
                  ? 'trace-arrow-references'
                  : 'trace-arrow';
            const d = edgePath(source, target);
            const isHighlighted = hasFocus && focusedEdgeIds.has(relation.id);
            const isDimmed = hasFocus && !isHighlighted;
            const edgeLabel = `${relation.kind.toUpperCase()}: ${nameById.get(relation.sourceSymbolId) ?? ''} → ${nameById.get(targetId) ?? ''}`;
            return (
              <g
                key={relation.id}
                className={`trace-edge trace-${relation.kind}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}${onInspectEdge ? ' is-clickable' : ''}`}
                data-relation-id={relation.id}
                role={onInspectEdge ? 'button' : undefined}
                tabIndex={onInspectEdge ? 0 : undefined}
                aria-label={
                  onInspectEdge
                    ? `${edgeLabel} — ${m.comprehension.edgeInspectTitle}`
                    : undefined
                }
                onMouseEnter={() => setHoveredEdgeId(relation.id)}
                onMouseLeave={() =>
                  setHoveredEdgeId((prev) =>
                    prev === relation.id ? null : prev,
                  )
                }
                onFocus={() => setHoveredEdgeId(relation.id)}
                onBlur={() =>
                  setHoveredEdgeId((prev) =>
                    prev === relation.id ? null : prev,
                  )
                }
                onClick={
                  onInspectEdge
                    ? () => onInspectEdge(relation.siteEvidenceId, relation.id)
                    : undefined
                }
                onKeyDown={
                  onInspectEdge
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onInspectEdge(relation.siteEvidenceId, relation.id);
                        }
                      }
                    : undefined
                }
              >
                <path
                  className="trace-edge-line"
                  d={d}
                  markerEnd={`url(#${markerId})`}
                />
                <path className="trace-edge-hit" d={d}>
                  <title>
                    {edgeLabel}
                    {onInspectEdge
                      ? ` — ${m.comprehension.edgeInspectTitle}`
                      : ''}
                  </title>
                </path>
              </g>
            );
          })}
          {symbols.map((symbol, index) => {
            const point = positions.get(symbol.id);
            if (!point) return null;
            const isRoot = rootSymbolId === symbol.id;
            const interactive = Boolean(onFollowSymbol) && !isRoot;
            const isDimmed = hasFocus && !focusedNodeIds.has(symbol.id);
            const isHighlighted = hasFocus && focusedNodeIds.has(symbol.id);
            return (
              <g
                key={symbol.id}
                className={`trace-node${isRoot ? ' trace-node-root' : ''}${interactive ? ' trace-node-interactive' : ''}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                aria-label={
                  interactive
                    ? format(m.trace.followSymbol, { name: symbol.name })
                    : undefined
                }
                onMouseEnter={() => setHoveredNodeId(symbol.id)}
                onMouseLeave={() =>
                  setHoveredNodeId((prev) => (prev === symbol.id ? null : prev))
                }
                onFocus={() => setHoveredNodeId(symbol.id)}
                onBlur={() =>
                  setHoveredNodeId((prev) => (prev === symbol.id ? null : prev))
                }
                onClick={
                  interactive ? () => onFollowSymbol!(symbol) : undefined
                }
                onKeyDown={
                  interactive
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onFollowSymbol!(symbol);
                        }
                      }
                    : undefined
                }
              >
                <title>
                  {symbol.kind} {symbol.name} — {symbol.filePath}:
                  {symbol.range.start.line}
                </title>
                <rect
                  x={point.x}
                  y={point.y}
                  width={NODE_WIDTH}
                  height={NODE_HEIGHT}
                  rx="5"
                />
                <g clipPath={`url(#trace-node-clip-${index})`}>
                  <text
                    x={point.x + 10}
                    y={point.y + 22}
                    className="trace-node-name"
                  >
                    {truncateLabel(symbol.name, 22)}
                  </text>
                  <text
                    x={point.x + 10}
                    y={point.y + 42}
                    className="trace-node-location"
                  >
                    {truncateLabel(symbol.filePath.split('/').at(-1) ?? '', 18)}
                    :{symbol.range.start.line}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
