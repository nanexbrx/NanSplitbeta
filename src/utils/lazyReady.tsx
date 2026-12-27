import React, { lazy, useState } from 'react';

type AnyComponent = React.ComponentType<any>;

/**
 * Seperti React.lazy, tapi kalau berkasnya sudah diunduh langsung ditampilkan.
 * React.lazy selalu lewat Suspense dulu, dan React menahannya sampai 300 ms.
 */
export function lazyReady<C extends AnyComponent>(load: () => Promise<C>) {
  let ready: C | null = null;
  const preload = async () => {
    ready = await load();
    return ready;
  };
  const Lazy = lazy(async () => ({ default: (await preload()) as AnyComponent }));

  const LazyReady = (props: React.ComponentProps<C>) => {
    const [Component] = useState<AnyComponent>(() => ready ?? Lazy);
    return <Component {...props} />;
  };
  return Object.assign(LazyReady, { preload });
}
