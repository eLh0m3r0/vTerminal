/**
 * docs/screenshots/m2c/*.png (npm run screenshots): the SSH dialog states, an SSH workspace with
 * its badge/status bar/explorer gate, and the reconnect overlay — in dark and light.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { repoRoot, runInTerminal, terminalText, waitForPrompt } from './helpers/app';
import { addSshWorkspace, launchWithSsh } from './helpers/ssh';
import { startSshd } from './helpers/sshd';

const out = join(repoRoot, 'docs', 'screenshots', 'm2c');

async function shot(page: Page, name: string, scheme: string): Promise<void> {
  await page.waitForTimeout(250); // let transitions settle
  await page.screenshot({ path: join(out, `${name}-${scheme}.png`) });
}

for (const scheme of ['dark', 'light'] as const) {
  test(`SSH UI in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const sshd = await startSshd();
    for (const name of ['api-server', 'deploy', 'notes']) mkdirSync(join(sshd.remoteRoot, name));
    const vt = await launchWithSsh(sshd, {
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page, app } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1280, height: 800 });
      });
      await page.keyboard.press('Shift+Meta+O');
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('option')).toHaveCount(6);
      await shot(page, 'dialog-hosts', scheme);

      await dialog.getByRole('combobox').fill('vt-pass');
      await dialog.getByRole('combobox').press('Enter');
      await expect(dialog.getByRole('alert')).toBeVisible();
      await dialog.getByLabel('Remote folder').fill(sshd.remoteRoot);
      await shot(page, 'dialog-sign-in', scheme);

      await dialog.getByRole('button', { name: 'Change Host' }).click();
      await dialog.getByRole('combobox').fill('vt-changed');
      await dialog.getByRole('combobox').press('Enter');
      await expect(dialog.getByRole('alert')).toBeVisible();
      await shot(page, 'dialog-host-key-changed', scheme);

      await dialog.getByRole('button', { name: 'Change Host' }).click();
      await dialog.getByRole('combobox').fill('vt-test');
      await dialog.getByRole('combobox').press('Enter');
      await expect(dialog.getByRole('status')).toHaveText('Connected to vt-test');
      await dialog.getByLabel('Remote folder').fill(sshd.remoteRoot);
      await expect(dialog.getByText('Folder found')).toBeVisible();
      await dialog.getByRole('button', { name: 'Browse…' }).click();
      await expect(dialog.locator('.ssh-folders__item')).toHaveCount(3);
      await shot(page, 'dialog-connected', scheme);
      await page.keyboard.press('Escape');

      await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
      await waitForPrompt(page);
      await runInTerminal(page, 'clear; ls -1; uname -s');
      await expect.poll(() => terminalText(page)).toContain('Darwin');
      await page.keyboard.press('Alt+Meta+B');
      await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
      await shot(page, 'workspace', scheme);

      sshd.dropConnections();
      await expect(page.locator('.ssh-exit')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.ssh-gate')).toHaveAttribute('data-ssh-gate', 'lost');
      await shot(page, 'connection-lost', scheme);
    } finally {
      await vt.dispose();
      await sshd.stop();
    }
  });
}
