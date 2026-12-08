import {
  formatMessage,
  formatResolutionStatus,
  type Messages,
} from '../shared/i18n/index.tsx';
import type { CodeSymbol, GraphProjection } from './types.ts';

export type LineCallLens = {
  key: string;
  kind: 'calls' | 'references';
  status: 'exact' | 'uncertain';
  label: string;
  title: string;
  onActivate: (trigger: HTMLButtonElement) => void;
};

export function buildSourceCallLenses(params: {
  root: CodeSymbol | null;
  graph: GraphProjection | null;
  m: Messages;
  format: typeof formatMessage;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
  ) => void;
}): ReadonlyMap<number, readonly LineCallLens[]> {
  const { root, graph, m, format, onFollowSymbol, onSelectEvidence } = params;
  const byLine = new Map<number, LineCallLens[]>();
  if (!root || !graph) return byLine;

  const symbolsById = new Map(
    graph.graph.symbols.map((sym) => [sym.id, sym] as const),
  );
  const evidenceById = new Map(
    graph.graph.evidenceRefs.map((ref) => [ref.id, ref] as const),
  );
  const seen = new Set<string>();

  for (const rel of graph.graph.relations) {
    if (rel.sourceSymbolId !== root.id) continue;
    const site = evidenceById.get(rel.siteEvidenceId);
    if (!site || site.fileId !== root.fileId) continue;
    const line = site.range.start.line;
    const lensKind = rel.kind === 'references' ? 'references' : 'calls';
    if (rel.resolution.status === 'exact') {
      const target = symbolsById.get(rel.resolution.targetId);
      if (!target || target.id === root.id) continue;
      const dedupeKey = `${line}:exact:${lensKind}:${target.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const bucket = byLine.get(line) ?? [];
      if (bucket.length < 3) {
        bucket.push({
          key: dedupeKey,
          kind: lensKind,
          status: 'exact',
          label: `${lensKind === 'references' ? '↗' : '→'} ${target.name}`,
          title: format(m.comprehension.jumpToTargetTitle, {
            name: target.name,
            location: `${target.filePath}:${target.range.start.line}`,
          }),
          onActivate: () => onFollowSymbol(target),
        });
        byLine.set(line, bucket);
      }
    } else {
      const statusLabel = formatResolutionStatus(m, rel.resolution.status);
      const dedupeKey = `${line}:uncertain:${rel.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const bucket = byLine.get(line) ?? [];
      if (bucket.length < 3) {
        bucket.push({
          key: dedupeKey,
          kind: lensKind,
          status: 'uncertain',
          label: `? ${statusLabel}`,
          title: format(m.comprehension.inspectUncertainTitle, {
            status: statusLabel,
          }),
          onActivate: (trigger) =>
            onSelectEvidence(rel.siteEvidenceId, trigger, rel.id),
        });
        byLine.set(line, bucket);
      }
    }
  }
  return byLine;
}

export function summarizeDirectConnections(
  root: CodeSymbol | null,
  graph: GraphProjection | null,
) {
  const callersMap = new Map<string, CodeSymbol>();
  const callsMap = new Map<string, CodeSymbol>();
  const refsMap = new Map<string, CodeSymbol>();
  let nonExactCount = graph?.unknowns.items.length ?? 0;
  if (root && graph) {
    const symbolsById = new Map(
      graph.graph.symbols.map((sym) => [sym.id, sym] as const),
    );
    for (const rel of graph.graph.relations) {
      if (rel.resolution.status !== 'exact') {
        nonExactCount++;
        continue;
      }
      if (
        rel.resolution.targetId === root.id &&
        rel.sourceSymbolId !== root.id
      ) {
        const src = symbolsById.get(rel.sourceSymbolId);
        if (src) callersMap.set(src.id, src);
      } else if (rel.sourceSymbolId === root.id) {
        const dst = symbolsById.get(rel.resolution.targetId);
        if (dst) {
          if (rel.kind === 'references') refsMap.set(dst.id, dst);
          else callsMap.set(dst.id, dst);
        }
      }
    }
  }
  const callers = [...callersMap.values()];
  const calls = [...callsMap.values()];
  const references = [...refsMap.values()];
  return {
    callers,
    calls,
    references,
    nonExactCount,
    hasAny:
      callers.length > 0 ||
      calls.length > 0 ||
      references.length > 0 ||
      nonExactCount > 0,
  };
}
