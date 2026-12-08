import { useState } from 'react';
import { useI18n, type Messages } from '../shared/i18n/index.tsx';
import type { CodeSymbol, GraphProjection } from './types.ts';

type Props = {
  graph: GraphProjection['graph'];
  rootSymbolId?: string | null;
  depth?: 1 | 2;
  onDepthChange?: (depth: 1 | 2) => void;
  onFollowSymbol?: (symbol: CodeSymbol) => void;
  onInspectEdge?: (evidenceId: string, relationId: string) => void;
};

type Point = { x: number; y: number };

const NODE_WIDTH = 180;
const NODE_HEIGHT = 56;
const COL_GAP = 72;
const ROW_GAP = 22;
const PAD_X = 20;
const HEADER_HEIGHT = 34;

function truncateLabel(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function columnLabel(m: Messages, layer: number): string {
  if (layer <= -2) return m.comprehension.colUpstream2;
  if (layer === -1) return m.comprehension.colCallers;
  if (layer === 0) return m.comprehension.colActive;
  if (layer === 1) return m.comprehension.colCallees;
  return m.comprehension.colDownstream2;
}

function computeLayeredLayout(
  graph: GraphProjection['graph'],
  rootSymbolId: string | null | undefined,
) {
  const symbols = graph.symbols;
  const symbolIds = new Set(symbols.map((sym) => sym.id));
  const exactEdges = graph.relations.filter(
    (rel) =>
      rel.resolution.status === 'exact' &&
      rel.resolution.targetId !== null &&
      symbolIds.has(rel.sourceSymbolId) &&
      symbolIds.has(rel.resolution.targetId),
  );

  const layerById = new Map<string, number>();
  if (rootSymbolId && symbolIds.has(rootSymbolId)) {
    layerById.set(rootSymbolId, 0);
    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const rel of exactEdges) {
      const targetId = rel.resolution.targetId!;
      if (rel.sourceSymbolId === targetId) continue;
      const out = outAdj.get(rel.sourceSymbolId) ?? [];
      out.push(targetId);
      outAdj.set(rel.sourceSymbolId, out);
      const inc = inAdj.get(targetId) ?? [];
      inc.push(rel.sourceSymbolId);
      inAdj.set(targetId, inc);
    }
    // 1. Place direct callees (+1) and direct callers (-1) strictly first
    for (const next of outAdj.get(rootSymbolId) ?? []) {
      if (!layerById.has(next)) layerById.set(next, 1);
    }
    for (const prev of inAdj.get(rootSymbolId) ?? []) {
      if (!layerById.has(prev)) layerById.set(prev, -1);
    }
    // 2. Place hop-2 downstream (+2) and hop-2 upstream (-2)
    for (const next of outAdj.get(rootSymbolId) ?? []) {
      for (const hop2 of outAdj.get(next) ?? []) {
        if (!layerById.has(hop2)) layerById.set(hop2, 2);
      }
      for (const coCaller of inAdj.get(next) ?? []) {
        if (!layerById.has(coCaller)) layerById.set(coCaller, -2);
      }
    }
    for (const prev of inAdj.get(rootSymbolId) ?? []) {
      for (const hop2 of inAdj.get(prev) ?? []) {
        if (!layerById.has(hop2)) layerById.set(hop2, -2);
      }
      for (const sibling of outAdj.get(prev) ?? []) {
        if (!layerById.has(sibling)) layerById.set(sibling, 2);
      }
    }
  }

  for (const sym of symbols) {
    if (!layerById.has(sym.id)) layerById.set(sym.id, 2);
  }

  const columnsMap = new Map<number, CodeSymbol[]>();
  for (const sym of symbols) {
    const layer = layerById.get(sym.id) ?? 0;
    const list = columnsMap.get(layer) ?? [];
    list.push(sym);
    columnsMap.set(layer, list);
  }

  const sortedLayers = [...columnsMap.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(
    1,
    ...sortedLayers.map((layer) => columnsMap.get(layer)!.length),
  );
  const contentHeight = maxRows * NODE_HEIGHT + (maxRows - 1) * ROW_GAP;
  const positions = new Map<string, Point>();
  const columns: { layer: number; x: number }[] = [];

  sortedLayers.forEach((layer, colIndex) => {
    const colSymbols = columnsMap.get(layer)!;
    const x = PAD_X + colIndex * (NODE_WIDTH + COL_GAP);
    columns.push({ layer, x });
    const startY = HEADER_HEIGHT + 8;
    colSymbols.forEach((sym, rowIndex) => {
      positions.set(sym.id, {
        x,
        y: startY + rowIndex * (NODE_HEIGHT + ROW_GAP),
      });
    });
  });

  const width = Math.max(
    520,
    PAD_X * 2 +
      sortedLayers.length * NODE_WIDTH +
      Math.max(0, sortedLayers.length - 1) * COL_GAP +
      24,
  );
  const height = HEADER_HEIGHT + contentHeight + 24;
  return { columns, positions, visibleRelations: exactEdges, width, height };
}

function edgePath(source: Point, target: Point): string {
  if (source.x === target.x && source.y === target.y) {
    const right = source.x + NODE_WIDTH;
    return `M ${right} ${source.y + 14} C ${right + 38} ${source.y - 6}, ${right + 38} ${source.y + 62}, ${right} ${source.y + 42}`;
  }
  if (source.x === target.x) {
    const below = target.y > source.y;
    const x = source.x + NODE_WIDTH / 2;
    const startY = source.y + (below ? NODE_HEIGHT : 0);
    const endY = target.y + (below ? 0 : NODE_HEIGHT);
    const bow = below ? 26 : -26;
    const midY = (startY + endY) / 2;
    return `M ${x} ${startY} Q ${x + bow} ${midY}, ${x} ${endY}`;
  }
  const toRight = source.x < target.x;
  const startX = source.x + (toRight ? NODE_WIDTH : 0);
  const endX = target.x + (toRight ? 0 : NODE_WIDTH);
  const startY = source.y + NODE_HEIGHT / 2;
  const endY = target.y + NODE_HEIGHT / 2;
  const middleX = (startX + endX) / 2;
  return `M ${startX} ${startY} C ${middleX} ${startY}, ${middleX} ${endY}, ${endX} ${endY}`;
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
        className="trace-graph-scroll"
        role="region"
        tabIndex={0}
        aria-label="Scrollable relationship diagram"
      >
        <svg
          className="trace-graph"
          role="group"
          aria-label={`Bounded graph with ${symbols.length} returned symbols and ${visibleRelations.length} exact returned relationships.`}
          width={width}
          height={height}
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
            return (
              <g
                key={relation.id}
                className={`trace-edge trace-${relation.kind}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}${onInspectEdge ? ' is-clickable' : ''}`}
                data-relation-id={relation.id}
                onMouseEnter={() => setHoveredEdgeId(relation.id)}
                onMouseLeave={() =>
                  setHoveredEdgeId((prev) =>
                    prev === relation.id ? null : prev,
                  )
                }
                onClick={
                  onInspectEdge
                    ? () => onInspectEdge(relation.siteEvidenceId, relation.id)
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
                    {relation.kind.toUpperCase()}:{' '}
                    {nameById.get(relation.sourceSymbolId)}
                    {' → '}
                    {nameById.get(targetId)}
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
