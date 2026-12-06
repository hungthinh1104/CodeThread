import type { RefObject } from 'react';
import { NotesPanel } from './NotesPanel.tsx';
import { PathsPanel } from './PathsPanel.tsx';
import { SourcePanel } from './SourcePanel.tsx';
import { TestsPanel } from './TestsPanel.tsx';
import { TracePanel } from './TracePanel.tsx';
import type { AiNotesError } from './useAiNotes.ts';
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
  selectedRelationId: string | null;
  contextCandidates: FollowContextProjection['candidates'];
  contextSearchLoading: boolean;
  contextSearchMessage: string | null;
  onViewChange: (
    view: 'source' | 'trace' | 'paths' | 'tests' | 'notes',
  ) => void;
  onRelationKindsChange: (value: ('calls' | 'references')[]) => void;
  onDirectionChange: (value: 'outgoing' | 'incoming' | 'both') => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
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

const CAPABILITY_LABELS: Record<string, string> = {
  'declarations.v1': 'Declarations',
  'relationships.v1': 'Relationships',
  'named_functions.v1': 'Named functions',
  'direct_calls.v1': 'Direct calls',
  'imports.v1': 'Imports',
  'references.v1': 'Method references',
  'property_calls.v1': 'Property calls',
  'arrow_functions.v1': 'Arrow callables',
  'test_behavior.v1': 'Static tests',
  'decorators.v1': 'Decorators',
  'framework_wiring.v1': 'Framework wiring',
  'constructors.v1': 'Constructors',
};

function formatCapabilityName(key: string): string {
  return (
    CAPABILITY_LABELS[key] ?? key.replace(/\.v\d+$/, '').replace(/_/g, ' ')
  );
}

function formatCapabilityStatus(status: string): string {
  return status.replace(/_/g, ' ');
}

export function MainRegion({ inert, headingRef, model }: Props) {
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
            Source and trace
          </h2>
          {root ? (
            <p className="selected-symbol">
              <strong>
                {root.kind} {root.name}
              </strong>
              <code>
                {root.filePath}:{root.range.start.line}:
                {root.range.start.column}
              </code>
            </p>
          ) : (
            <p className="muted">Choose a source-backed symbol to begin.</p>
          )}
        </div>
        <div
          className="view-tabs"
          role="tablist"
          aria-label="Investigation view"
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
            title="Read verified source declaration and direct connections"
            onClick={() => model.onViewChange('source')}
          >
            Source
          </button>
          <button
            id="trace-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'trace'}
            aria-controls="trace-panel"
            tabIndex={model.activeView === 'trace' ? 0 : -1}
            title="Inspect direct callers, callees, references, and unknowns"
            onClick={() => model.onViewChange('trace')}
          >
            Trace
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
            title="Find multi-hop static call chains to another symbol"
            onClick={() => model.onViewChange('paths')}
          >
            Paths
          </button>
          <button
            id="tests-tab"
            type="button"
            role="tab"
            aria-selected={model.activeView === 'tests'}
            aria-controls="tests-panel"
            tabIndex={model.activeView === 'tests' ? 0 : -1}
            title="View static test files and tests referencing this symbol"
            onClick={() => model.onViewChange('tests')}
          >
            Tests
          </button>
          {model.ai.aiStatus.enabled ? (
            <button
              id="notes-tab"
              type="button"
              role="tab"
              aria-selected={model.activeView === 'notes'}
              aria-controls="notes-panel"
              tabIndex={model.activeView === 'notes' ? 0 : -1}
              title="Draft evidence-bound static notes using AI"
              onClick={() => model.onViewChange('notes')}
            >
              Notes
            </button>
          ) : null}
        </div>
      </div>

      <div className="pane-body">
        <div className="main-content">
          <SourcePanel
            hidden={model.activeView !== 'source'}
            scope={model.scope}
            root={root}
            graph={model.graph}
            projectCount={model.projectCount}
            evidence={model.evidence}
            evidenceLoading={model.evidenceLoading}
            evidenceError={model.evidenceError}
            onRetryEvidence={model.onRetryEvidence}
            onSelectEvidence={model.onSelectEvidence}
            onFollowSymbol={model.onFollowSymbol}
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
              <summary>Snapshot coverage by capability</summary>
              <ul>
                {Object.entries(model.session.coverageByCapability).map(
                  ([capability, status]) => (
                    <li key={capability}>
                      <span title={capability}>
                        {formatCapabilityName(capability)}
                      </span>
                      <span>{formatCapabilityStatus(status)}</span>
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
