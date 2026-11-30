/**
 * Below these window widths the sidebars give way to the pane area (their state is kept). An
 * explicit toggle still shows them — as an overlay above the pane area (workbench/sidebars.ts).
 */
export const narrowLeft = window.matchMedia('(max-width: 900px)');
export const narrowRight = window.matchMedia('(max-width: 1080px)');
