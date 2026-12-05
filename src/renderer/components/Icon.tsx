/** Small line icons (16×16 grid, 1.5 px stroke, currentColor). Decorative: always aria-hidden. */
const PATHS = {
  terminal: 'M2.5 3.5h11v9h-11z M5 6.5l2 1.75L5 10 M8.5 10.25h2.5',
  file: 'M4 2.5h5l3 3v8H4z M9 2.5v3h3',
  preview:
    'M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z M8 6.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5z',
  diff: 'M5 2.5v6 M2 5.5h6 M3 12.5h5 M11 2.75v10 M9 10.5l2 2 2-2',
  search: 'M7 2.75a4.25 4.25 0 1 0 0 8.5 4.25 4.25 0 0 0 0-8.5z M10.25 10.25l3 3',
  settings:
    'M12.63 6.39L14.25 6.63L14.25 9.37L12.63 9.61L12.41 10.14L13.39 11.45L11.45 13.39L10.14 12.41L9.61 12.63L9.37 14.25L6.63 14.25L6.39 12.63L5.86 12.41L4.55 13.39L2.61 11.45L3.59 10.14L3.37 9.61L1.75 9.37L1.75 6.63L3.37 6.39L3.59 5.86L2.61 4.55L4.55 2.61L5.86 3.59L6.39 3.37L6.63 1.75L9.37 1.75L9.61 3.37L10.14 3.59L11.45 2.61L13.39 4.55L12.41 5.86z M8 5.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2z',
  plus: 'M8 3.25v9.5 M3.25 8h9.5',
  minus: 'M3.25 8h9.5',
  filter: 'M2.5 3.5h11l-4.25 5v4l-2.5 1.25V8.5z',
  close: 'M4.25 4.25l7.5 7.5 M11.75 4.25l-7.5 7.5',
  chevronRight: 'M6.25 4l4 4-4 4',
  chevronLeft: 'M9.75 4l-4 4 4 4',
  chevronDown: 'M4 6.25l4 4 4-4',
  chevronUp: 'M4 9.75l4-4 4 4',
  code: 'M5.5 4.5L2 8l3.5 3.5 M10.5 4.5L14 8l-3.5 3.5',
  sidebarLeft: 'M2.5 3h11v10h-11z M6 3v10',
  sidebarRight: 'M2.5 3h11v10h-11z M10 3v10',
  splitRight: 'M2.5 3h11v10h-11z M8 3v10',
  splitDown: 'M2.5 3h11v10h-11z M2.5 8h11',
  maximize: 'M3 6.5V3h3.5 M13 6.5V3H9.5 M3 9.5V13h3.5 M13 9.5V13H9.5',
  restore: 'M6.5 3v3.5H3 M9.5 3v3.5H13 M6.5 13V9.5H3 M9.5 13V9.5H13',
  folder: 'M2 4.25h4l1.5 1.5H14v7H2z',
  more: 'M3.75 8h.01 M8 8h.01 M12.25 8h.01',
  arrowUp: 'M8 13V3.5 M4.25 7.25L8 3.5l3.75 3.75',
  arrowDown: 'M8 3v9.5 M4.25 8.75L8 12.5l3.75-3.75',
  restart: 'M3.25 8a4.75 4.75 0 1 0 1.4-3.36 M3.25 2.75v3h3',
  play: 'M5 3.25v9.5L12.75 8z',
  warning: 'M8 2.5l6 10.5H2z M8 6.5v3 M8 11.25h.01',
  info: 'M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5z M8 7.25v4 M8 4.9h.01',
  error:
    'M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5z M5.75 5.75l4.5 4.5 M10.25 5.75l-4.5 4.5',
  server: 'M2.5 2.75h11v4.5h-11z M2.5 8.75h11v4.5h-11z M5 5h.01 M5 11h.01 M8 5h3 M8 11h3',
  check: 'M3.5 8.25l3 3 6-6.5',
  arrowRight: 'M3 8h9.5 M8.75 4.25L12.5 8l-3.75 3.75',
  // Settings, palette and agents (M2d).
  sliders: 'M2.5 4.5h7 M12 4.5h1.5 M2.5 11.5h2 M7 11.5h6.5 M10.5 3v3 M5.5 10v3',
  palette:
    'M8 1.75a6.25 6.25 0 0 0 0 12.5c.9 0 1.4-.6 1.4-1.3 0-.9-.7-1.2-.7-2 0-.7.6-1.2 1.3-1.2h1.6a2.65 2.65 0 0 0 2.65-2.65C14.25 4.2 11.45 1.75 8 1.75z M4.75 8h.01 M6 5h.01 M9.25 4.5h.01',
  keyboard:
    'M1.75 4.25h12.5v7.5H1.75z M4 6.75h.01 M6.5 6.75h.01 M9 6.75h.01 M11.5 6.75h.01 M5 9.25h6',
  bell: 'M4.25 10.5V7a3.75 3.75 0 0 1 7.5 0v3.5l1.25 1.5H3z M6.75 13.5a1.4 1.4 0 0 0 2.5 0',
  shield:
    'M8 1.75l5.25 2v4c0 3.2-2.3 5.6-5.25 6.5-2.95-.9-5.25-3.3-5.25-6.5v-4z M5.75 8l1.6 1.6 2.9-3.1',
  layers: 'M8 2.25l5.75 3L8 8.25l-5.75-3z M2.25 8.25L8 11.25l5.75-3 M2.25 11L8 14l5.75-3',
  pencil: 'M10.5 2.75l2.75 2.75-7.5 7.5H3v-2.75z M9 4.25l2.75 2.75',
  copy: 'M5.5 5.5h7.75v7.75H5.5z M10.5 5.5V2.75H2.75v7.75H5.5',
  trash: 'M2.75 4.25h10.5 M6.25 4.25V2.75h3.5v1.5 M4 4.25l.75 9.5h6.5l.75-9.5',
  download: 'M8 2.5v8 M4.75 7.5L8 10.75l3.25-3.25 M2.75 13.25h10.5',
  upload: 'M8 10.75v-8 M4.75 5.75L8 2.5l3.25 3.25 M2.75 13.25h10.5',
  // The action bar (docs/DESIGN.md).
  command:
    'M6 6V4.5a1.5 1.5 0 1 0-1.5 1.5H6z M10 6V4.5a1.5 1.5 0 1 1 1.5 1.5H10z M6 10v1.5a1.5 1.5 0 1 1-1.5-1.5H6z M10 10v1.5a1.5 1.5 0 1 0 1.5-1.5H10z M6 6h4v4H6z',
  findInFiles:
    'M2.5 3.5h9 M2.5 6.5h4.5 M2.5 9.5h3 M10.25 7.25a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M12.1 11.85l1.65 1.65',
  sun: 'M8 5.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5z M8 1.75v1.25 M8 13v1.25 M1.75 8H3 M13 8h1.25 M3.6 3.6l.9.9 M11.5 11.5l.9.9 M3.6 12.4l.9-.9 M11.5 4.5l.9-.9',
  moon: 'M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z',
  agent:
    'M8 1.75v1.5 M4.5 5.25h7a1.75 1.75 0 0 1 1.75 1.75v4.25a1.75 1.75 0 0 1-1.75 1.75h-7a1.75 1.75 0 0 1-1.75-1.75V7a1.75 1.75 0 0 1 1.75-1.75z M6 8.75h.01 M10 8.75h.01',
} as const;

export type IconName = keyof typeof PATHS;

export interface IconProps {
  readonly name: IconName;
  readonly size?: number;
  readonly className?: string;
}

export function Icon({ name, size = 16, className }: IconProps): React.JSX.Element {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      // Icons grow with the interface size, like the text next to them.
      style={{
        width: `calc(${size}px * var(--ui-scale))`,
        height: `calc(${size}px * var(--ui-scale))`,
      }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
