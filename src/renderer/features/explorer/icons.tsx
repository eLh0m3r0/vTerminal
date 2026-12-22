/** Explorer-specific line icons (same 16×16 / 1.5 px grid as components/Icon). Decorative. */
const PATHS = {
  file: 'M4 2.5h5l3 3v8H4z M9 2.5v3h3',
  folder: 'M2 4.25h4l1.5 1.5H14v7H2z',
  folderOpen: 'M2 12.75V4.25h4l1.5 1.5H13v1.5 M2 12.75l1.75-5.5h10.5l-1.75 5.5z',
  link: 'M6.75 9.25l2.5-2.5 M7.5 5.25l.9-.9a2.3 2.3 0 0 1 3.25 3.25l-.9.9 M8.5 10.75l-.9.9a2.3 2.3 0 0 1-3.25-3.25l.9-.9',
  newFile: 'M4 2.5h5l3 3v8H4z M9 2.5v3h3 M8 7.75v3.5 M6.25 9.5h3.5',
  newFolder: 'M2 4.25h4l1.5 1.5H14v7H2z M8 7.25v3.5 M6.25 9h3.5',
  collapse: 'M4.5 3h7 M4.5 13h7 M5.75 9.75L8 7.5l2.25 2.25 M5.75 6.25 8 4l2.25 2.25',
  refresh: 'M12.75 8a4.75 4.75 0 1 1-1.4-3.36 M12.75 2.75v3h-3',
  sort: 'M5 3v10 M2.75 10.75L5 13l2.25-2.25 M11 13V3 M8.75 5.25L11 3l2.25 2.25',
  filter: 'M2.75 3.75h10.5 M4.75 8h6.5 M6.75 12.25h2.5',
  chevronRight: 'M6.25 4l4 4-4 4',
  chevronDown: 'M4 6.25l4 4 4-4',
  close: 'M4.25 4.25l7.5 7.5 M11.75 4.25l-7.5 7.5',
  more: 'M3.75 8h.01 M8 8h.01 M12.25 8h.01',
  warning: 'M8 2.5l6 10.5H2z M8 6.5v3 M8 11.25h.01',
  move: 'M8 2.5v11 M5.5 5L8 2.5 10.5 5 M5.5 11L8 13.5 10.5 11',
  copy: 'M5.5 5.5h7v7h-7z M3.5 10.5v-7h7',
  terminal: 'M2.5 3.5h11v9h-11z M5 6.5l2 1.75L5 10 M8.5 10.25h2.5',
  blocked: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5z M3.95 3.95l8.1 8.1',
} as const;

export type ExplorerIconName = keyof typeof PATHS;

export function ExplorerIcon({
  name,
  size = 16,
  className,
}: {
  readonly name: ExplorerIconName;
  readonly size?: number;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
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
