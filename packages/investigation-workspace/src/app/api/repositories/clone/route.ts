import {
  errorResponse,
  forbiddenResponse,
  jsonResponse,
  trustedLocalRequest,
} from '../../../../server/http.ts';
import { cloneBackendRepository } from '../../../../server/backend-client.ts';
import { parseRequestJson } from '../../../../server/workspace-bff.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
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
    const body = await parseRequestJson(request);
    return jsonResponse(await cloneBackendRepository(body));
  } catch (error) {
    return errorResponse(error);
  }
}
