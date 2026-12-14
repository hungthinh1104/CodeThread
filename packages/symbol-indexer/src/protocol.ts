import type {
  AnalysisFacts,
  AnalysisResourceProfile,
} from '@codethread/code-model';

import type { PreparedFile, ProjectDiagnostic } from './analysis-types.js';
import type {
  ProjectWorkerContext,
  WorkspacePackage,
} from './project-types.js';
export interface WorkerInput {
  resourceProfile: AnalysisResourceProfile;
  heapLimitBytes: number;
  repositoryId: string;
  sourceFingerprint: string;
  analyzerBuildHash: string;
  configurationHash: string;
  files: PreparedFile[];
  project?: ProjectWorkerContext;
}
export type WorkerOutput =
  | {
      ok: true;
      facts: AnalysisFacts;
      contextDiagnostics?: readonly ProjectDiagnostic[];
      workerPeakRssBytes?: number;
      phaseTimings?: { compilerMs: number; extractionMs: number };
    }
  | { ok: false; code: string; message: string; sourcePath?: string };

export interface SessionInitInput {
  type: 'init';
  resourceProfile: AnalysisResourceProfile;
  heapLimitBytes: number;
  repositoryId: string;
  sourceFingerprint: string;
  analyzerBuildHash: string;
  files: PreparedFile[];
  metadata: PreparedFile[];
  workspacePackages: WorkspacePackage[];
}

export interface SessionAnalyzeRequest {
  type: 'analyze';
  id: number;
  configurationHash: string;
  configPath: string | null;
  rootPaths: string[];
  referencePaths: string[];
}

export type SessionWorkerMessage =
  SessionInitInput | SessionAnalyzeRequest | { type: 'close' };

export type SessionWorkerResponse =
  | { type: 'init'; ok: true }
  | {
      type: 'init';
      ok: false;
      code: string;
      message: string;
      sourcePath?: string;
    }
  | { type: 'result'; id: number; output: WorkerOutput };
