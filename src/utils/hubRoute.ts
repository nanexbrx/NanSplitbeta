export interface PublicHubRouteMatch {
  isPublicHubRoute: boolean;
  shareToken: string;
  memberId: string | null;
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
  if (String(flag || '').trim().toLowerCase() === 'true') {
    return true;
  }
  const host = (
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  return host.endsWith('.vercel.app');
}

export function extractShareTokenFromInput(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  try {
    const asUrl = new URL(
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://example.invalid/${trimmed.replace(/^\/+/, '')}`
    );
    const q = asUrl.searchParams.get('hub')?.trim();
    if (q) return q;
    const match = asUrl.pathname.match(/\/hub\/([^/]+)/);
    if (match && match[1]) return decodeURIComponent(match[1]).trim();
  } catch {}
  return trimmed;
}

export function detectPublicHubRoute(href?: string): PublicHubRouteMatch {
  if (!href && typeof window === 'undefined') {
    return { isPublicHubRoute: false, shareToken: '', memberId: null };
  }
  try {
    const url = new URL(href || window.location.href);
    const memberId = url.searchParams.get('member')?.trim() || null;
    if (url.searchParams.has('hub')) {
      const queryHub = (url.searchParams.get('hub') || '').trim();
      return {
        isPublicHubRoute: true,
        shareToken: queryHub,
        memberId,
      };
    }
    const pathMatch = url.pathname.match(/^\/hub\/([^/]+)\/?$/);
    if (pathMatch && pathMatch[1]) {
      return {
        isPublicHubRoute: true,
        shareToken: decodeURIComponent(pathMatch[1]).trim(),
        memberId,
      };
    }
    if (url.pathname === '/hub' || url.pathname === '/hub/') {
      return { isPublicHubRoute: true, shareToken: '', memberId };
    }
  } catch {}
  return { isPublicHubRoute: false, shareToken: '', memberId: null };
}
