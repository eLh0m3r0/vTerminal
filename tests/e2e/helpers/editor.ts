/** E2E helpers for editor, preview, diff, search and quick open (track M2b). */
import { expect, type Locator, type Page } from '@playwright/test';

/** Opens a file through quick open (⌘P), optionally to the side (⌘↵). */
export async function quickOpen(
  page: Page,
  query: string,
  options: { toSide?: boolean; expect?: string } = {},
): Promise<void> {
  await page.keyboard.press('Meta+P');
  const input = page.getByRole('combobox', { name: 'Quick open' });
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(page.locator('.palette__option').first()).toContainText(
    options.expect ?? query.replace(/:.*$/, '').split('/').pop() ?? query,
  );
  await expect(
    page.locator('.palette__option').first().locator('.quick-open__name'),
  ).toHaveAttribute('data-kind', 'file');
  await page.keyboard.press(options.toSide ? 'Meta+Enter' : 'Enter');
  await expect(input).toBeHidden();
}

/** The CodeMirror content element of the n-th visible editor. */
export function editorContent(page: Page, index = 0): Locator {
  return page.locator('.document-editor__host .cm-content').nth(index);
}

/** Text of the n-th editor's document as CodeMirror shows it (lines joined with \n). */
export async function editorText(page: Page, index = 0): Promise<string> {
  return editorContent(page, index).evaluate((element) =>
    [...element.querySelectorAll(':scope > .cm-line')].map((line) => line.textContent).join('\n'),
  );
}

/** Pane header title of the active item in each pane, in DOM order. */
export async function paneTitles(page: Page): Promise<string[]> {
  return page.locator('.pane-header__title, .pane-tab__title').allTextContents();
}

export function modifiedMarks(page: Page): Locator {
  return page.getByRole('img', { name: 'Unsaved changes' });
}
