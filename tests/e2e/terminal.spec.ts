import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, runInTerminal, terminalText } from './helpers/app';

test('a folder passed on the command line opens as workspace with a shell in it', async () => {
  const vt = await launchWithWorkspace({
    env: {
      ELECTRON_LEAK_TEST: '1',
      NODE_LEAK_TEST: '1',
      npm_config_leak_test: '1',
      VITE_LEAK_TEST: '1',
    },
  });
  try {
    const { page } = vt;
    await expect(page.locator('.sidebar-workspace__name')).toHaveText('project');
    await runInTerminal(page, 'pwd');
    await expect.poll(() => terminalText(page)).toContain(`\n${vt.project}`);

    // SPEC §4: terminal identity is set and nothing of Electron/Node/npm/Vite/ours leaks.
    await runInTerminal(
      page,
      'echo "id=$TERM:$COLORTERM:$TERM_PROGRAM:${TERM_PROGRAM_VERSION:+v}"',
    );
    await expect
      .poll(() => terminalText(page))
      .toContain('id=xterm-256color:truecolor:vTerminal:v');
    await runInTerminal(
      page,
      "echo leaks=$(env | grep -cE '^(ELECTRON_|NODE_|npm_|VITE_|_?VTERM_|CHROME_)')",
    );
    await expect.poll(() => terminalText(page)).toContain('leaks=0');
  } finally {
    await vt.dispose();
  }
});

test('shell integration reports the cwd to the status bar and tab title', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    mkdirSync(join(vt.project, 'sub dir'));
    await runInTerminal(page, "cd 'sub dir'");
    await expect(page.locator('.status-bar__cwd')).toContainText('project/sub dir');
    await expect(page.locator('.tab--active .tab__title')).toHaveText('sub dir');
    await runInTerminal(page, 'sleep 30');
    await expect(page.locator('.tab--active .tab__title')).toHaveText('sleep — sub dir');
    await page.keyboard.press('Control+C');
    await expect(page.locator('.tab--active .tab__title')).toHaveText('sub dir');
    await runInTerminal(page, 'false');
    await expect(page.locator('.status-bar')).toContainText('Last command exited with 1');
  } finally {
    await vt.dispose();
  }
});
