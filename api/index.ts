import type { IncomingMessage, ServerResponse } from 'node:http';
import app from '../server.js';

type ServerlessReq = IncomingMessage & {
  body?: unknown;
  _body?: boolean;
  readableEnded?: boolean;
};

const PROOF_HINT_MAX_BYTES = 340 * 1024;

function normalizeVercelApiUrl(rawUrl: string | undefined): string {
  const parsed = new URL(rawUrl || '/api', 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__vercel_api_path');
  parsed.searchParams.delete('__vercel_api_path');
  const qs = parsed.searchParams.toString();

  let targetPath = parsed.pathname;
  if (targetPath === '/api/index' || targetPath === '/api/index.ts') {
    const cleanSubPath = (rewrittenPath || '').replace(/^\/+/, '');
    targetPath = cleanSubPath ? `/api/${cleanSubPath}` : '/api';
  }

  return qs ? `${targetPath}?${qs}` : targetPath;
}

export default function handler(req: ServerlessReq, res: ServerResponse) {
  req.url = normalizeVercelApiUrl(req.url);

  // If the runtime pre-parsed req.body and drained the stream, mark _body so express.json() will not hang.
  if (req.body !== undefined && req._body !== true && req.readableEnded) {
    if (
      req.url.startsWith('/api/payment-hub/analyze-proof-hint') ||
      req.url.startsWith('/api/payment-hub/visitor-verify-proof') ||
      req.url.startsWith('/api/payment-hub/verify-proof-report')
    ) {
      const contentLength = Number(req.headers['content-length'] || 0);
      const serializedBytes =
        typeof req.body === 'string'
          ? Buffer.byteLength(req.body)
          : Buffer.byteLength(JSON.stringify(req.body));

      if (contentLength > PROOF_HINT_MAX_BYTES || serializedBytes > PROOF_HINT_MAX_BYTES) {
        res.statusCode = 413;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            error: 'Ukuran gambar melebihi batas analisis bukti transfer (maks 200 KB JPEG).',
          })
        );
        return;
      }
    }
    req._body = true;
  }

  return app(req as any, res as any);
}
