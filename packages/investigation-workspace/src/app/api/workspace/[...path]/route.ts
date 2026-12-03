import { z } from 'zod';
import {
  errorResponse,
  forbiddenResponse,
  jsonResponse,
  sessionIdFromCookie,
  trustedLocalRequest,
} from '../../../../server/http.ts';
import {
  queryBackendProjectPaths,
  queryBackendProjectTestTrace,
  queryBackendProjectTests,
  queryBackendSymbolTests,
  readBackendProjectFileContent,
  synthesizeBackendProjectAi,
} from '../../../../server/backend-client.ts';
import {
  assertWorkspaceSession,
  forwardViewerOperation,
  parseRequestJson,
  WorkspaceBffError,
  workspaceMetadata,
  workspaceScanIdSchema,
} from '../../../../server/workspace-bff.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ path: string[] }> };

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  try {
    if (!trustedLocalRequest(request, true)) return forbiddenResponse();
    if (new URL(request.url).search)
      return jsonResponse(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Query parameters are not supported.',
          },
        },
        400,
      );
    const { path } = await context.params;
    if (path.length !== 1)
      return jsonResponse(
        {
          error: {
            code: 'WORKSPACE_OPERATION_NOT_FOUND',
            message: 'The requested operation is not available.',
          },
        },
        404,
      );
    const scan = workspaceScanIdSchema.safeParse(
      request.headers.get('x-codethread-scan-id'),
    );
    if (!scan.success)
      throw new WorkspaceBffError(
        400,
        'INVALID_REQUEST',
        'A valid workspace scan identity is required.',
      );
    const payload = await parseRequestJson(
      request,
      path[0] === 'ai' ? 4 * 1024 : undefined,
    );
    const sessionId = sessionIdFromCookie(request, scan.data);
    if (path[0] === 'meta') {
      if (!z.strictObject({}).safeParse(payload).success)
        throw new WorkspaceBffError(
          400,
          'INVALID_REQUEST',
          'Workspace metadata requires an empty request object.',
        );
      return jsonResponse({
        workspace: await workspaceMetadata(sessionId, scan.data),
      });
    }
    if (path[0] === 'paths') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(await queryBackendProjectPaths(scan.data, payload));
    }
    if (path[0] === 'tests') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(await queryBackendProjectTests(scan.data, payload));
    }
    if (path[0] === 'test-trace') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(
        await queryBackendProjectTestTrace(scan.data, payload),
      );
    }
    if (path[0] === 'symbol-tests') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(await queryBackendSymbolTests(scan.data, payload));
    }
    if (path[0] === 'file-content') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(
        await readBackendProjectFileContent(scan.data, payload),
      );
    }
    if (path[0] === 'ai') {
      assertWorkspaceSession(sessionId, scan.data);
      return jsonResponse(
        await synthesizeBackendProjectAi(scan.data, payload, request.signal),
      );
    }
    return jsonResponse(
      await forwardViewerOperation(sessionId, scan.data, path[0]!, payload),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
