import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  formatCapabilityName,
  formatCoverageStatus,
  formatSymbolKind,
  useI18n,
} from '../shared/i18n/index.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { PathsPanel } from './PathsPanel.tsx';
import { SourcePanel } from './SourcePanel.tsx';
import { TestsPanel } from './TestsPanel.tsx';
import { TracePanel } from './TracePanel.tsx';
import type { AiNotesError } from './useAiNotes.ts';
import type { TrailStep } from './useWorkspaceHistory.ts';
import type {
  AiStatusResponse,
  AiSynthesisResponse,
  AiTaskKind,
  CodeSymbol,
  EvidenceProjection,
  FollowContextProjection,
  GraphProjection,
  PathsProjection,
  Scope,
  SessionProjection,
} from './types.ts';

export type MainModel = {
  scope: Scope | null;
  selected: CodeSymbol | null;
  selectedFilePath: string | null;
  evidence: EvidenceProjection['items'][number] | null;
  evidenceLoading: boolean;
  evidenceError: string | null;
  graph: GraphProjection | null;
  graphLoading: boolean;
  graphError: string | null;
  session: SessionProjection | null;
  projectCount: number;
  activeView: 'source' | 'trace' | 'paths' | 'tests' | 'notes';
  relationKinds: ('calls' | 'references')[];
  direction: 'outgoing' | 'incoming' | 'both';
  depth: 1 | 2;
  trail: readonly TrailStep[];
  selectedRelationId: string | null;
  contextCandidates: FollowContextProjection['candidates'];
  contextSearchLoading: boolean;
  contextSearchMessage: string | null;
  onViewChange: (
    view: 'source' | 'trace' | 'paths' | 'tests' | 'notes',
  ) => void;
  onRelationKindsChange: (value: ('calls' | 'references')[]) => void;
  onDirectionChange: (value: 'outgoing' | 'incoming' | 'both') => void;
  onDepthChange: (value: 1 | 2) => void;
  onJumpTrail: (index: number) => void;
  onShowProjectMap: () => void;
  onFilterModule: (directory: string) => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLElement | null,
    relationId?: string,
    verifiedFromPath?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  onRetryGraph: () => void;
  onRetryEvidence: () => void;
  onFindContexts: () => void;
  onChooseContext: (
    candidate: FollowContextProjection['candidates'][number],
  ) => void;
  ai: {
    aiStatus: AiStatusResponse;
    task: AiTaskKind;
    onTaskChange: (task: AiTaskKind) => void;
    pathTarget: CodeSymbol | null;
    onPathTargetChange: (symbol: CodeSymbol | null) => void;
    pathDepth: number;
    onPathDepthChange: (depth: number) => void;
    pathContext: PathsProjection | null;
    loading: boolean;
    notes: AiSynthesisResponse | null;
    error: AiNotesError | null;
    onDraft: () => void;
    onCancel: () => void;
    onExplainPath: (
      target: CodeSymbol,
      depth: number,
      projection: PathsProjection,
    ) => void;
  };
};

type Props = {
  inert: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  model: MainModel;
};

export function MainRegion({ inert, headingRef, model }: Props) {
  const { m } = useI18n();
  const [linkCopied, setLinkCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );
  function copyCurrentLink() {
    if (typeof window === 'undefined' || !navigator.clipboard?.writeText)
      return;
    void navigator.clipboard
      .writeText(window.location.href)
      .then(() => {
        setLinkCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setLinkCopied(false), 1800);
      })
      .catch(() => {});
  }
  const root = model.selected;
  const traceCount =
    (model.graph?.graph.relations.length ?? 0) +
    (model.graph?.unknowns.items.length ?? 0);
  return (
    <main
      className="region main-region"
      aria-labelledby="workspace-heading"
      inert={inert}
    >
      <div className="main-heading pane-header">
        <div className="main-heading-meta">
          <h2 id="workspace-heading" ref={headingRef} tabIndex={-1}>
            {m.main.heading}
          </h2>
          {root ? (
            <p className="selected-symbol">
              <strong>
                {formatSymbolKind(m, root.kind)} {root.name}
              </strong>
              <code>
                {root.filePath}:{root.range.start.line}:
                {root.range.start.column}
              </code>
              {model.session ? (
                <button
                  type="button"
                  className="btn-ghost small-btn project-map-return-btn"
                  onClick={model.onShowProjectMap}
                >
                  {m.comprehension.projectMapBtn}
                </button>
              ) : null}
              <button
                type="button"
                className="btn-ghost small-btn"
                onClick={copyCurrentLink}
              >
                {linkCopied
                  ? m.comprehension.copiedLinkBtn
                  : m.comprehension.copyLinkBtn}
              </button>
            </p>
          ) : model.selectedFilePath ? (
            <p className="selected-symbol">
              <code>{model.selectedFilePath}</code>
              {model.session ? (
                <button
                  type="button"
                  className="btn-ghost small-btn project-map-return-btn"
                  onClick={model.onShowProjectMap}
                >
                  {m.comprehension.projectMapBtn}
                </button>
              ) : null}
            </p>
          ) : (
            <p className="muted">{m.main.chooseSymbolPrompt}</p>
          )}
        </div>
        <div
          className="view-tabs"
          role="tablist"
          aria-label={m.main.viewTabsLabel}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const order: readonly (
              'source' | 'trace' | 'paths' | 'tests' | 'notes'
            )[] = model.ai.aiStatus.enabled
              ? ['source', 'trace', 'paths', 'tests', 'notes']
              : ['source', 'trace', 'paths', 'tests'];
            const currentIndex = order.indexOf(model.activeView);
            const nextIndex =
              event.key === 'ArrowRight'
                ? (currentIndex + 1) % order.length
                : (currentIndex - 1 + order.length) % order.length;
            const next = order[nextIndex]!;
            model.onViewChange(next);
            document.getElementById(`${next}-tab`)?.focus();
          }}
        >
          <button
            id="source-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'source'}
            aria-controls="source-panel"
            tabIndex={model.activeView === 'source' ? 0 : -1}
            title={m.main.tipSource}
            onClick={() => model.onViewChange('source')}
          >
            {m.main.tabSource}
          </button>
          <button
            id="trace-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'trace'}
            aria-controls="trace-panel"
            tabIndex={model.activeView === 'trace' ? 0 : -1}
            title={m.main.tipTrace}
            onClick={() => model.onViewChange('trace')}
          >
            {m.main.tabTrace}
            {root && traceCount > 0 ? (
              <span className="tab-count" aria-hidden="true">
                {traceCount}
              </span>
            ) : null}
          </button>
          <button
            id="paths-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'paths'}
            aria-controls="paths-panel"
            tabIndex={model.activeView === 'paths' ? 0 : -1}
            title={m.main.tipPaths}
            onClick={() => model.onViewChange('paths')}
          >
            {m.main.tabPaths}
          </button>
          <button
            id="tests-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'tests'}
            aria-controls="tests-panel"
            tabIndex={model.activeView === 'tests' ? 0 : -1}
            title={m.main.tipTests}
            onClick={() => model.onViewChange('tests')}
          >
            {m.main.tabTests}
          </button>
          {model.ai.aiStatus.enabled ? (
            <button
              id="notes-tab"
              type="button"
              role="tab"
              aria-selected={model.activeView === 'notes'}
              aria-controls="notes-panel"
              tabIndex={model.activeView === 'notes' ? 0 : -1}
              title={m.main.tipNotes}
              onClick={() => model.onViewChange('notes')}
            >
              {m.main.tabNotes}
            </button>
          ) : null}
        </div>
      </div>

      <div className="pane-body">
        <div className="main-content">
          {model.trail.length > 1 ? (
            <nav
              className="investigation-trail"
              aria-label={m.comprehension.trailLabel}
            >
              <span className="trail-prefix">
                {m.comprehension.trailPrefix}:
              </span>
              <ol className="trail-list">
                {model.trail.map((step, idx) => {
                  const isCurrent = idx === model.trail.length - 1;
                  return (
                    <li key={`${step.index}-${step.symbol.id}`}>
                      {idx > 0 ? (
                        <span className="trail-sep" aria-hidden="true">
                          ›
                        </span>
                      ) : null}
                      {isCurrent ? (
                        <span className="trail-current" aria-current="step">
                          {step.symbol.name}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="trail-step-btn"
                          title={`${step.symbol.filePath}:${step.symbol.range.start.line}`}
                          onClick={() => model.onJumpTrail(step.index)}
                        >
                          {step.symbol.name}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ol>
            </nav>
          ) : null}
          <SourcePanel
            hidden={model.activeView !== 'source'}
            scope={model.scope}
            session={model.session}
            root={root}
            selectedFilePath={model.selectedFilePath}
            graph={model.graph}
            projectCount={model.projectCount}
            evidence={model.evidence}
            evidenceLoading={model.evidenceLoading}
            evidenceError={model.evidenceError}
            onRetryEvidence={model.onRetryEvidence}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
            onShowProjectMap={model.onShowProjectMap}
            onFilterModule={model.onFilterModule}
            onOpenTrace={() => model.onViewChange('trace')}
            contextCandidates={model.contextCandidates}
            contextSearchLoading={model.contextSearchLoading}
            contextSearchMessage={model.contextSearchMessage}
            onFindContexts={model.onFindContexts}
            onChooseContext={model.onChooseContext}
          />

          <TracePanel
            hidden={model.activeView !== 'trace'}
            root={root}
            graphProjection={model.graph}
            graphLoading={model.graphLoading}
            graphError={model.graphError}
            onRetryGraph={model.onRetryGraph}
            relationKinds={model.relationKinds}
            onRelationKindsChange={model.onRelationKindsChange}
            direction={model.direction}
            onDirectionChange={model.onDirectionChange}
            depth={model.depth}
            onDepthChange={model.onDepthChange}
            selectedRelationId={model.selectedRelationId}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
          />

          <PathsPanel
            hidden={model.activeView !== 'paths'}
            root={root}
            scope={model.scope}
            relationKinds={model.relationKinds}
            onRelationKindsChange={model.onRelationKindsChange}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
            aiEnabled={model.ai.aiStatus.enabled}
            onExplainPath={model.ai.onExplainPath}
          />

          <TestsPanel
            hidden={model.activeView !== 'tests'}
            scope={model.scope}
            selected={root}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
          />

          <NotesPanel
            hidden={model.activeView !== 'notes'}
            aiStatus={model.ai.aiStatus}
            root={root}
            scope={model.scope}
            graph={model.graph}
            direction={model.direction}
            relationKinds={model.relationKinds}
            task={model.ai.task}
            onTaskChange={model.ai.onTaskChange}
            pathTarget={model.ai.pathTarget}
            onPathTargetChange={model.ai.onPathTargetChange}
            pathDepth={model.ai.pathDepth}
            onPathDepthChange={model.ai.onPathDepthChange}
            pathContext={model.ai.pathContext}
            loading={model.ai.loading}
            notes={model.ai.notes}
            error={model.ai.error}
            onDraft={model.ai.onDraft}
            onCancel={model.ai.onCancel}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
          />

          {model.session ? (
            <details className="session-coverage">
              <summary>{m.main.snapshotCoverage}</summary>
              <ul>
                {Object.entries(model.session.coverageByCapability).map(
                  ([capability, status]) => (
                    <li key={capability}>
                      <span title={capability}>
                        {formatCapabilityName(m, capability)}
                      </span>
                      <span title={status}>
                        {formatCoverageStatus(m, status)}
                      </span>
                    </li>
                  ),
                )}
              </ul>
            </details>
          ) : null}
        </div>
      </div>
    </main>
  );
}
