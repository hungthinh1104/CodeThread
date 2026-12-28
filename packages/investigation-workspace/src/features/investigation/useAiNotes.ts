import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, readAiStatus, readViewer } from './api.ts';
import {
  errorMessage,
  readSymbolPaths,
  unwrapScoped,
  type ApiResponse,
} from './scoped-api.ts';
import type {
  AiStatusResponse,
  AiSynthesisResponse,
  AiTaskKind,
  CodeSymbol,
  PathsProjection,
  Scope,
} from './types.ts';

export type AiNotesError = {
  code: string;
  message: string;
  retryable: boolean;
};

type Input = {
  scope: Scope | null;
  root: CodeSymbol | null;
  relationKinds: ('calls' | 'references')[];
  direction: 'outgoing' | 'incoming' | 'both';
};

export function useAiNotes(input: Input) {
  const { scope, root, relationKinds, direction } = input;
  const [aiStatus, setAiStatus] = useState<AiStatusResponse>({
    enabled: false,
  });
  const [task, setTask] = useState<AiTaskKind>('explain_trace');
  const [pathTarget, setPathTarget] = useState<CodeSymbol | null>(null);
  const [pathDepth, setPathDepth] = useState(3);
  const [pathContext, setPathContext] = useState<PathsProjection | null>(null);
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState<AiSynthesisResponse | null>(null);
  const [error, setError] = useState<AiNotesError | null>(null);

  const requestGen = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const aiStatusPromiseRef = useRef<Promise<AiStatusResponse> | null>(null);

  const abortInFlight = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => {
    let active = true;
    const promise = readAiStatus().then((status) => {
      if (active) setAiStatus(status);
      return status;
    });
    aiStatusPromiseRef.current = promise;
    return () => {
      active = false;
      abortInFlight();
    };
  }, [abortInFlight]);

  const waitForAiStatus = useCallback(async (): Promise<AiStatusResponse> => {
    if (aiStatusPromiseRef.current) return aiStatusPromiseRef.current;
    const promise = readAiStatus();
    aiStatusPromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    ++requestGen.current;
    abortInFlight();
    setLoading(false);
    setNotes(null);
    setError(null);
    setPathTarget(null);
    setPathContext(null);
  }, [
    scope?.scanId,
    scope?.projectId,
    scope?.snapshotId,
    root?.id,
    abortInFlight,
  ]);

  const relationKindsKey = relationKinds.join(',');
  useEffect(() => {
    ++requestGen.current;
    abortInFlight();
    setLoading(false);
    setNotes(null);
    setError(null);
    setPathContext(null);
  }, [relationKindsKey, direction, abortInFlight]);

  const draftNotes = useCallback(
    async (overrides?: {
      task?: AiTaskKind;
      target?: CodeSymbol | null;
      depth?: number;
      hasProjection?: boolean;
    }) => {
      if (!aiStatus.enabled || !scope || !root) return;
      const activeTask = overrides?.task ?? task;
      const activeTarget =
        overrides?.target !== undefined ? overrides.target : pathTarget;
      const activeDepth = overrides?.depth ?? pathDepth;

      if (activeTask === 'explain_path' && !activeTarget) {
        setError({
          code: 'INVALID_REQUEST',
          message: 'Select a target symbol to explain static paths.',
          retryable: false,
        });
        return;
      }

      const gen = ++requestGen.current;
      abortInFlight();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      setNotes(null);

      // Hydrate multi-hop path metadata in parallel when drafting explain_path without a current projection.
      const needsHydration =
        overrides?.hasProjection !== undefined
          ? !overrides.hasProjection
          : !pathContext;
      if (activeTask === 'explain_path' && activeTarget && needsHydration) {
        void readSymbolPaths(
          root.id,
          activeTarget.id,
          scope,
          relationKinds,
          activeDepth,
        )
          .then((projection) => {
            if (gen === requestGen.current && !controller.signal.aborted) {
              setPathContext(projection);
            }
          })
          .catch(() => {
            // Non-fatal: AI synthesis still succeeds and falls back to generic labels.
          });
      }

      const requestBody =
        activeTask === 'explain_path'
          ? {
              task: activeTask,
              paths: {
                snapshotId: scope.snapshotId,
                fromSymbolId: root.id,
                toSymbolId: activeTarget!.id,
                relationKinds,
                depth: activeDepth,
                pathLimit: 5,
                nodeLimit: 100,
              },
              maxClaims: 6,
              maxNextSteps: 3,
            }
          : {
              task: activeTask,
              neighbors: {
                snapshotId: scope.snapshotId,
                symbolId: root.id,
                direction,
                relationKinds,
                depth: 1,
                nodeLimit: 50,
              },
              maxClaims: 5,
              maxNextSteps: 3,
            };

      try {
        const response = await readViewer<ApiResponse<AiSynthesisResponse>>(
          scope.scanId,
          'ai',
          { projectId: scope.projectId, request: requestBody },
          controller.signal,
        );
        if (gen !== requestGen.current) return;
        const result = unwrapScoped(response, scope);
        if (
          result.snapshotId !== scope.snapshotId ||
          result.rootSymbolId !== root.id ||
          result.task !== activeTask
        ) {
          setError({
            code: 'SNAPSHOT_MISMATCH',
            message:
              'AI notes response did not match the active snapshot, symbol, or task.',
            retryable: false,
          });
          return;
        }
        setNotes(result);
      } catch (err) {
        if (gen !== requestGen.current || controller.signal.aborted) return;
        if (err instanceof ApiFailure) {
          const isModelConfig404 =
            err.code === 'AI_PROVIDER_ERROR' &&
            err.message.includes('HTTP 404');
          setError({
            code: err.code,
            message: err.message,
            retryable:
              err.code !== 'AI_DISABLED' &&
              !isModelConfig404 &&
              (err.status === 429 ||
                err.status === 502 ||
                err.status === 503 ||
                err.status === 504),
          });
        } else {
          setError({
            code: 'AI_REQUEST_FAILED',
            message: errorMessage(err),
            retryable: true,
          });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (gen === requestGen.current) setLoading(false);
      }
    },
    [
      aiStatus.enabled,
      scope,
      root,
      task,
      pathTarget,
      pathDepth,
      pathContext,
      relationKinds,
      direction,
      abortInFlight,
    ],
  );

  const chooseTask = useCallback(
    (nextTask: AiTaskKind) => {
      ++requestGen.current;
      abortInFlight();
      setTask(nextTask);
      setLoading(false);
      setNotes(null);
      setError(null);
      if (nextTask !== 'explain_path') setPathContext(null);
    },
    [abortInFlight],
  );

  const choosePathTarget = useCallback(
    (nextTarget: CodeSymbol | null) => {
      ++requestGen.current;
      abortInFlight();
      setPathTarget(nextTarget);
      setPathContext(null);
      setLoading(false);
      setNotes(null);
      setError(null);
    },
    [abortInFlight],
  );

  const choosePathDepth = useCallback(
    (nextDepth: number) => {
      ++requestGen.current;
      abortInFlight();
      setPathDepth(nextDepth);
      setPathContext(null);
      setLoading(false);
      setNotes(null);
      setError(null);
    },
    [abortInFlight],
  );

  const cancelDraft = useCallback(() => {
    ++requestGen.current;
    abortInFlight();
    setLoading(false);
  }, [abortInFlight]);

  const preparePathExplanation = useCallback(
    (
      target: CodeSymbol,
      depth: number,
      projection: PathsProjection | null = null,
    ) => {
      setTask('explain_path');
      setPathTarget(target);
      setPathDepth(depth);
      setPathContext(projection);
      void draftNotes({
        task: 'explain_path',
        target,
        depth,
        hasProjection: projection !== null,
      });
    },
    [draftNotes],
  );

  return {
    aiStatus,
    waitForAiStatus,
    task,
    onTaskChange: chooseTask,
    pathTarget,
    onPathTargetChange: choosePathTarget,
    pathDepth,
    onPathDepthChange: choosePathDepth,
    pathContext,
    loading,
    notes,
    error,
    onDraft: () => void draftNotes(),
    onCancel: cancelDraft,
    onExplainPath: preparePathExplanation,
  };
}
