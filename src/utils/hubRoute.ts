export interface PublicHubRouteMatch {
  isPublicHubRoute: boolean;
  shareToken: string;
  memberId: string | null;
  payerKey: string | null;
}

export const DEFAULT_PUBLIC_HUB_ORIGIN = 'https://nansplitbeta.vercel.app';

export function isAiStudioPreviewHost(hostname?: string): boolean {
  const host = (
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  ).trim();
  return /^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(host);
}

export function isPublicHubOnlyDeployment(hostname?: string, envFlag?: string): boolean {
  const flag =
    envFlag ??
    (typeof import.meta !== 'undefined'
      ? (import.meta as any).env?.VITE_PUBLIC_HUB_ONLY
      : undefined);
  const mode = String(flag || '').trim().toLowerCase();
  if (mode === 'true') return true;
  // 'false' = proyek Vercel kedua yang berisi app utama
  if (mode === 'false') return false;
  const host = (
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  return host.endsWith('.vercel.app');
}

export function extractHubRouteParamsFromInput(rawInput: string): {
  shareToken: string;
  memberId: string | null;
  payerKey: string | null;
} {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return { shareToken: '', memberId: null, payerKey: null };
  try {
    const asUrl = new URL(
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://example.invalid/${trimmed.replace(/^\/+/, '')}`
    );
    const memberId = asUrl.searchParams.get('member')?.trim() || null;
    const payerKey = asUrl.searchParams.get('payer')?.trim() || null;
    const q = asUrl.searchParams.get('hub')?.trim();
    if (q) return { shareToken: q, memberId, payerKey };
    const match = asUrl.pathname.match(/\/hub\/([^/]+)/);
    if (match && match[1]) {
      return {
        shareToken: decodeURIComponent(match[1]).trim(),
        memberId,
        payerKey,
      };
    }
  } catch {}
  return { shareToken: trimmed, memberId: null, payerKey: null };
}

export function extractShareTokenFromInput(rawInput: string): string {
  return extractHubRouteParamsFromInput(rawInput).shareToken;
}

export function detectPublicHubRoute(href?: string): PublicHubRouteMatch {
  if (!href && typeof window === 'undefined') {
    return { isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null };
  }
  try {
    const url = new URL(href || window.location.href);
    const memberId = url.searchParams.get('member')?.trim() || null;
    // Note: Intentionally only reads `payer` capability token; spoofed `?role=payer` is ignored.
    const payerKey = url.searchParams.get('payer')?.trim() || null;
    if (url.searchParams.has('hub')) {
      const queryHub = (url.searchParams.get('hub') || '').trim();
      return {
        isPublicHubRoute: true,
        shareToken: queryHub,
        memberId,
        payerKey,
      };
    }
    const pathMatch = url.pathname.match(/^\/hub\/([^/]+)\/?$/);
    if (pathMatch && pathMatch[1]) {
      return {
        isPublicHubRoute: true,
        shareToken: decodeURIComponent(pathMatch[1]).trim(),
        memberId,
        payerKey,
      };
    }
    if (url.pathname === '/hub' || url.pathname === '/hub/') {
      return { isPublicHubRoute: true, shareToken: '', memberId, payerKey };
    }
  } catch {}
  return { isPublicHubRoute: false, shareToken: '', memberId: null, payerKey: null };
}
