// Phone layout helpers. Below the md breakpoint (768px) the mail client switches to a layout built
// for touch: one screen at a time, swipe actions, a floating Compose button, full-screen reading and
// writing. Desktop and tablet layouts are unchanged.
import { useEffect, useState } from 'react';

const PHONE_QUERY = '(max-width: 767px)';

// The "Antonis Mail" iPhone app (antwnakys/openinbox-app) adds "AntonisMail/" to its user agent.
export const inApp = typeof navigator !== 'undefined' && /AntonisMail\//.test(navigator.userAgent);

// The app's version from its user agent ("AntonisMail/1.1" → 101), or null outside the app. Lets the
// web app turn on features that need a newer app build.
export function appVersion(): number | null {
  const m = typeof navigator === 'undefined' ? null : /AntonisMail\/(\d+)\.(\d+)/.exec(navigator.userAgent);
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
}

export function isPhone(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches;
}

export function usePhone(): boolean {
  const [phone, setPhone] = useState(isPhone);
  useEffect(() => {
    const m = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(m.matches);
    m.addEventListener('change', onChange);
    return () => m.removeEventListener('change', onChange);
  }, []);
  return phone;
}

export type Haptic = 'selection' | 'light' | 'medium' | 'success' | 'warning';

// A tap of the iPhone's haptic engine. The app turns these messages into native haptics (builds that
// don't know them ignore them); in a browser this does nothing.
export function haptic(style: Haptic = 'light'): void {
  const native = (window as unknown as { ReactNativeWebView?: { postMessage: (m: string) => void } }).ReactNativeWebView;
  native?.postMessage(JSON.stringify({ type: 'haptic', style }));
}

// The part of the screen not covered by the on-screen keyboard. iOS doesn't shrink fixed elements
// when the keyboard opens, so full-screen sheets size themselves to this.
export function useVisualViewport(enabled: boolean): { height: number; top: number } | null {
  const [vv, setVv] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const v = window.visualViewport;
    if (!enabled || !v) return;
    const update = () => setVv({ height: v.height, top: v.offsetTop });
    update();
    v.addEventListener('resize', update);
    v.addEventListener('scroll', update);
    return () => {
      v.removeEventListener('resize', update);
      v.removeEventListener('scroll', update);
    };
  }, [enabled]);
  return enabled ? vv : null;
}
