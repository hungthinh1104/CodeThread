import {
  errorResponse,
  forbiddenResponse,
  jsonResponse,
  trustedLocalRequest,
} from '../../../../../server/http.ts';
import { cancelBackendScan } from '../../../../../server/backend-client.ts';
import { WorkspaceBffError } from '../../../../../server/workspace-bff.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string }> };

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
    const length = Number(request.headers.get('content-length') ?? 0);
    if (length > 0)
      throw new WorkspaceBffError(
        400,
        'INVALID_REQUEST',
        'Scan cancellation requires an empty request body.',
      );
    const { id } = await context.params;
    return jsonResponse(await cancelBackendScan(id));
  } catch (error) {
    return errorResponse(error);
  }
}
