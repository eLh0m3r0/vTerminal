/**
 * A title that truncates in the middle of a file name, keeping its extension: "render-compo….tsx"
 * rather than "render-component-w…". A suffix such as " (Preview)" gives way first (the item's
 * icon says the same), then the name's stem; the extension stays.
 */
export interface TitleParts {
  readonly stem: string;
  readonly extension: string;
  readonly suffix: string;
}

export function splitTitle(title: string): TitleParts {
  const match = /^(.+?)(\.[^.\s/]{1,10})?( \(.+\))?$/.exec(title);
  const stem = match?.[1] ?? title;
  const extension = match?.[2] ?? '';
  const suffix = match?.[3] ?? '';
  // Without an extension the whole title (suffix included) is one name: "Search: a.b c".
  if (!extension) return { stem: title, extension: '', suffix: '' };
  return { stem, extension, suffix };
}
