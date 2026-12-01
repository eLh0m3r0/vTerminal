// Types of release-notes.mjs (plain Node script, imported by its unit test).
export const INSTALL_START: string;
export const INSTALL_END: string;
export function between(text: string, start: string, end: string, what: string): string;
export function changelogEntry(text: string, version: string): string;
export function demote(markdown: string, levels: number): string;
export function releaseNotes(input: {
  readonly version: string;
  readonly zip: string;
  readonly sha256: string;
  readonly changelog: string;
  readonly readme: string;
  readonly readmeCs: string;
}): string;
