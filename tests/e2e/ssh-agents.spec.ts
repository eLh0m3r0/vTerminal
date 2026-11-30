/**
 * Agent awareness on an SSH terminal: the app cannot see the remote foreground process, so it
 * relies on what reaches the terminal in-band — here a fake agent on the temp sshd speaking the
 * Program Status Protocol (OSC 7501, answered by the local daemon through ssh). A notification
 * click brings that exact pane back from another workspace.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { installFakeAgents } from './helpers/agents';
import { menuCommand, runInTerminal, terminalText } from './helpers/app';
import { addSshWorkspace, expectNoSshProcesses, launchWithSsh } from './helpers/ssh';
import { startSshd, type TestSshd } from './helpers/sshd';

let sshd: TestSshd;
let home = '';

test.beforeEach(async () => {
  home = '';
  sshd = await startSshd();
});

test.afterEach(async () => {
  // Masters outlive the app by design (ControlPersist); they end with their server connection.
  await sshd.stop();
  if (home) await expectNoSshProcesses(home);
});

async function recordNotifications(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    (globalThis as { __vtNotifications?: Electron.Notification[] }).__vtNotifications = shown;
    Notification.prototype.show = function show(this: Electron.Notification): void {
      shown.push(this);
    };
  });
}

const titles = (app: ElectronApplication): Promise<string[]> =>
  app.evaluate(() =>
    ((globalThis as { __vtNotifications?: Electron.Notification[] }).__vtNotifications ?? []).map(
      (n) => n.title,
    ),
  );

test('an agent speaking the status protocol over SSH is shown, announced and revealed across workspaces', async () => {
  const vt = await launchWithSsh(sshd, { settings: { 'notifications.sound': false } });
  try {
    const { page, app } = vt;
    home = vt.home;
    await recordNotifications(app);
    const agents = installFakeAgents(home);
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('remote:');
    // The fake agent runs on the "remote" host (the temp sshd serves this machine).
    await runInTerminal(page, agents.command('claude', 'protocol'));
    const badge = page.locator('.pane .agent-badge, .pane-actions .agent-badge');
    await expect(badge).toContainText('Claude');
    await expect(badge).toHaveAttribute('data-agent-state', 'working', { timeout: 10_000 });
    // The local ssh client is never mistaken for the remote foreground.
    await expect(page.locator('.status-bar')).not.toContainText('ssh');

    // Look elsewhere: another (local) workspace becomes active, so the agent is not watched.
    const other = join(home, 'elsewhere');
    mkdirSync(other);
    await app.evaluate(({ dialog }, folder) => {
      (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = () =>
        Promise.resolve({ canceled: false, filePaths: [folder] });
    }, other);
    await menuCommand(app, 'workspace.openFolder');
    await expect(page.locator('.sidebar-workspace__name')).toHaveCount(2);
    await expect
      .poll(() => titles(app), { timeout: 15_000 })
      .toContain('Claude needs your permission');

    // Clicking the notification returns to the SSH workspace with that pane focused.
    await app.evaluate(() => {
      const shown = (globalThis as { __vtNotifications?: Electron.Notification[] })
        .__vtNotifications;
      shown?.find((n) => n.title === 'Claude needs your permission')?.emit('click');
    });
    await expect(page.locator('.sidebar-workspace__row--active')).toContainText('remote');
    await expect(
      page.locator('.pane[data-active="true"] .agent-badge, .pane-actions .agent-badge'),
    ).toHaveAttribute('data-agent-state', 'waiting');

    // The agent quits remotely and says so: done (nothing else can tell over SSH).
    agents.quit('claude');
    await expect(page.locator('.pane .agent-badge, .pane-actions .agent-badge')).toHaveAttribute(
      'data-agent-state',
      'done',
      {
        timeout: 10_000,
      },
    );
  } finally {
    await vt.dispose();
  }
});
