// The composer with its rich text editor (TipTap) is the largest part of the mail client. It loads
// when it's first needed (and in the background shortly after the mail list), so the list shows sooner.
import { lazy, Suspense, type ComponentProps } from 'react';
import type { Composer as ComposerImpl } from './Composer';

const Impl = lazy(() => import('./Composer').then((m) => ({ default: m.Composer })));

export function preloadComposer(): void {
  import('./Composer').catch(() => undefined);
}

export function Composer(props: ComponentProps<typeof ComposerImpl>) {
  return (
    <Suspense fallback={null}>
      <Impl {...props} />
    </Suspense>
  );
}
