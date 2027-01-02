// Every icon the window shows, as inline SVG.
//
// Icons are drawn here, never as emoji, Unicode symbols or single letters: a character's glyph comes from whichever
// font has it, so its size, weight and baseline differ from font to font and from its neighbours, and it cannot follow
// the surrounding text colour the way `currentColor` does. An icon is inline rather than an <img> so that it takes the
// colour of the element it sits in. Lucide icons are copied in as their inner elements, without a runtime icon library.

import type { ReactNode } from "react";

type IconProps = { size: number };

function Icon({ size, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Lucide `square-kanban`. */
export function BoardIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M8 7v7" />
      <path d="M12 7v4" />
      <path d="M16 7v9" />
    </Icon>
  );
}

/** Lucide `waypoints`: a project's topology. */
export function TopologyIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <circle cx="12" cy="4.5" r="2.5" />
      <path d="m10.2 6.3-3.9 3.9" />
      <circle cx="4.5" cy="12" r="2.5" />
      <path d="M7 12h10" />
      <circle cx="19.5" cy="12" r="2.5" />
      <path d="m13.8 17.7 3.9-3.9" />
      <circle cx="12" cy="19.5" r="2.5" />
    </Icon>
  );
}

/** Lucide `square-terminal`: a project's command lines. */
export function CommandLineIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    </Icon>
  );
}

/** Lucide `folder`. */
export function FolderIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </Icon>
  );
}

/** Lucide `settings`. */
export function SettingsIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

/** Lucide `network`. */
export function NetworkIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <rect x="16" y="16" width="6" height="6" rx="1" />
      <rect x="2" y="16" width="6" height="6" rx="1" />
      <rect x="9" y="2" width="6" height="6" rx="1" />
      <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
      <path d="M12 12V8" />
    </Icon>
  );
}

/** Lucide `chevron-right`. */
export function ChevronRightIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="m9 18 6-6-6-6" />
    </Icon>
  );
}

/** Lucide `chevrons-down-up`. */
export function CollapseAllIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="m7 20 5-5 5 5" />
      <path d="m7 4 5 5 5-5" />
    </Icon>
  );
}

/** Lucide `chevrons-up-down`. */
export function ExpandAllIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="m7 15 5 5 5-5" />
      <path d="m7 9 5-5 5 5" />
    </Icon>
  );
}

/** Lucide `message-square`: a standalone session. */
export function MessageSquareIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
    </Icon>
  );
}

/** Lucide `plus`. */
export function PlusIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </Icon>
  );
}

/** Lucide `x`. */
export function CloseIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Icon>
  );
}

/** Lucide `rotate-ccw`: a restore of a project, a pool or a standalone session. */
export function RestoreIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </Icon>
  );
}

/** Lucide `loader-circle`: a restore that runs, and a session that is starting. */
export function LoaderIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </Icon>
  );
}

/** Lucide `circle-check`: a completed task. */
export function CircleCheckIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </Icon>
  );
}

/** Lucide `check`. */
export function CheckIcon({ size }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M20 6 9 17l-5-5" />
    </Icon>
  );
}
