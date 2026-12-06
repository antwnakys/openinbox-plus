import type { SVGProps } from 'react';

// A small line drawing of a walkie-talkie, in the same style as the lucide icons used elsewhere
// (24x24, round strokes in currentColor). Marks Intercom conversations in mail lists.
export function WalkieTalkie(props: SVGProps<SVGSVGElement>) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      {/* antenna */}
      <path d="M9 7V2" />
      {/* body */}
      <rect x="6" y="7" width="12" height="15" rx="2" />
      {/* channel knob */}
      <path d="M15 7V5" />
      {/* speaker grille */}
      <path d="M10 11h4" />
      <path d="M10 14h4" />
      {/* button */}
      <circle cx="12" cy="18" r="0.6" />
    </svg>
  );
}
