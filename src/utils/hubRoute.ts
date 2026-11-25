export interface PublicHubRouteMatch {
  isPublicHubRoute: boolean;
  shareToken: string;
  memberId: string | null;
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
