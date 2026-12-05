/**
 * Agent awareness end to end with fake agents (real processes named `codex` / `claude`, never real
 * agents): indicators in pane header, tab, sidebar and status bar, attention list, "next waiting
 * agent", Dock badge and notifications (asserted through a test seam in main, no real banner).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { installFakeAgents } from './helpers/agents';
import { launchWithWorkspace, runInTerminal, waitForPrompt } from './helpers/app';

interface Shown {
  readonly title: string;
  readonly subtitle: string;
  readonly body: string;
}

/** Replaces Notification.show in main with a recorder; clicking is simulated by emitting. */
async function recordNotifications(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    (globalThis as { __vtNotifications?: Electron.Notification[] }).__vtNotifications = shown;
    Notification.prototype.show = function show(this: Electron.Notification): void {
      shown.push(this);
    };
  });
}

function notifications(app: ElectronApplication): Promise<Shown[]> {
  return app.evaluate(() =>
    ((globalThis as { __vtNotifications?: Electron.Notification[] }).__vtNotifications ?? []).map(
      (n) => ({ title: n.title, subtitle: n.subtitle, body: n.body }),
    ),
  );
}

const dockBadge = (app: ElectronApplication): Promise<string> =>
  app.evaluate(({ app: electronApp }) => electronApp.dock?.getBadge() ?? '');

test('fake agents drive working → waiting → done everywhere, with attention list, next-waiting, badge and notifications', async () => {
  const vt = await launchWithWorkspace({
    settings: { 'agents.waitingAfterSeconds': 2, 'notifications.sound': false },
  });
  try {
    const { page, app } = vt;
    await recordNotifications(app);
    const agents = installFakeAgents(vt.home);

    // Tab 1: heuristic agent (codex). Tab 2: protocol agent (claude). Then look at tab 2's
    // second pane (a plain shell), so neither agent is the focused session.
    await runInTerminal(page, agents.command('codex', 'heuristic'));
    await expect(page.locator('.pane .agent-badge, .pane-actions .agent-badge')).toContainText(
      'Codex',
    );
    await expect(page.locator('.pane .agent-badge, .pane-actions .agent-badge')).toHaveAttribute(
      'data-agent-state',
      'idle',
    );
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await runInTerminal(page, agents.command('claude', 'protocol'));
    await page.keyboard.press('Meta+D');
    await waitForPrompt(page, 1);

    const firstTab = page.locator('.tab').nth(0);
    const secondPane = page.locator('.pane').nth(0);
    // Working shows up (codex: sustained output after its startup; claude: status protocol).
    await expect(firstTab.locator('.tab__status--working')).toBeVisible({ timeout: 15_000 });
    // Claude asks for permission: pane ring + badge with the reason, status line, notification.
    await expect(secondPane).toHaveAttribute('data-agent-state', 'waiting', { timeout: 15_000 });
    await expect(secondPane.locator('.agent-badge')).toContainText('Needs permission');
    // No pane highlight by default; Settings › Agents can ask for a border or a top line.
    await expect(secondPane).not.toHaveAttribute('data-agent-highlight');
    const settingsFile = join(vt.home, 'settings.json');
    const setHighlight = (value: string): void => {
      const current = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
      const next = { ...current, 'agents.paneHighlight': value };
      writeFileSync(settingsFile, JSON.stringify(next, null, 2));
    };
    setHighlight('border');
    await expect(secondPane).toHaveAttribute('data-agent-highlight', 'border');
    await expect
      .poll(() => secondPane.evaluate((el) => getComputedStyle(el, '::before').boxShadow))
      .not.toBe('none');
    setHighlight('line');
    await expect(secondPane).toHaveAttribute('data-agent-highlight', 'line');
    setHighlight('none');
    await expect(secondPane).not.toHaveAttribute('data-agent-highlight');
    await expect(firstTab.locator('.tab__status--waiting')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.sidebar-workspace__row .workspace-agents')).toHaveAttribute(
      'data-agent-state',
      'waiting',
    );
    // The sidebar tab rows show the state in colour too (not just a class on a hollow dot).
    const sidebarDot = page.locator('.sidebar-tab').nth(0).locator('.sidebar-tab__status');
    await expect(sidebarDot).toHaveClass(/sidebar-tab__status--(waiting|working)/);
    await expect
      .poll(() => sidebarDot.evaluate((el) => getComputedStyle(el).backgroundColor))
      .not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    await expect.poll(() => dockBadge(app), { timeout: 10_000 }).toBe('2');
    await expect(page.locator('.attention-button--status')).toContainText('2');

    // One notification per transition, or one summary when they coincide (coalescing).
    await expect
      .poll(
        async () =>
          (await notifications(app))
            .map((n) => n.title)
            .sort()
            .join(' | '),
        {
          timeout: 10_000,
        },
      )
      .toMatch(
        /^(2 sessions need your attention|Claude needs your permission \| Codex is waiting for you)$/,
      );

    // Attention list: both waiting, with the agent's own message; Enter reveals.
    await page.locator('.attention-button--status').click();
    const list = page.locator('.attention');
    await expect(list.locator('.attention__item[data-agent-state="waiting"]')).toHaveCount(2);
    await expect(list).toContainText('Allow Bash(rm -rf build)?');
    await list.locator('.attention__item', { hasText: 'Codex' }).press('Enter');
    await expect(list).toBeHidden();
    await expect(page.locator('.tab').nth(0)).toHaveClass(/tab--active/);
    await expect(
      page.locator('.pane[data-active="true"] .agent-badge, .pane-actions .agent-badge'),
    ).toContainText('Codex');

    // "Next waiting agent" cycles to the other one.
    await page.keyboard.press('Alt+Meta+A');
    await expect(page.locator('.tab').nth(1)).toHaveClass(/tab--active/);
    await expect(
      page.locator('.pane[data-active="true"] .agent-badge, .pane-actions .agent-badge'),
    ).toContainText('Claude');

    // Codex quits on its own while the user looks at Claude: done, announced, badge drops to 1.
    agents.quit('codex');
    const codexTab = page.locator('.tab').nth(0);
    await expect(codexTab.locator('.tab__status--done')).toBeVisible({ timeout: 10_000 });
    // The tab keeps the agent's name and says it is done (not just the folder, like every
    // other finished agent tab would).
    await expect(codexTab.locator('.tab__title')).toHaveText('Codex — project · done');
    await expect.poll(() => dockBadge(app), { timeout: 10_000 }).toBe('1');
    await expect
      .poll(async () => (await notifications(app)).map((n) => n.title), { timeout: 10_000 })
      .toContain('Codex exited');
    // Clicking the notification reveals that exact session.
    await app.evaluate(() => {
      const shown = (globalThis as { __vtNotifications?: Electron.Notification[] })
        .__vtNotifications;
      shown?.find((n) => n.title === 'Codex exited')?.emit('click');
    });
    await expect(codexTab).toHaveClass(/tab--active/);

    // Once no agent waits or works there is nothing to attend to: no badge at all (QA Q12).
    agents.quit('claude');
    await expect(page.locator('.attention-button')).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await vt.dispose();
  }
});

test('long-running commands are announced when they finish in a background tab', async () => {
  const vt = await launchWithWorkspace({ settings: { 'notifications.commandMinSeconds': 5 } });
  try {
    const { page, app } = vt;
    await recordNotifications(app);
    await runInTerminal(page, 'sleep 6; false');
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await expect
      .poll(async () => (await notifications(app)).map((n) => `${n.title}|${n.body}`), {
        timeout: 15_000,
      })
      .toEqual(['Command failed with exit code 1|sleep ran for 6 s.']);
  } finally {
    await vt.dispose();
  }
});

test('notifications respect the settings and the test button shows one', async () => {
  const vt = await launchWithWorkspace({ settings: { 'notifications.agentWaiting': false } });
  try {
    const { page, app } = vt;
    await recordNotifications(app);
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="agents"]').click();
    await page.getByRole('button', { name: 'Send Test Notification' }).click();
    await expect
      .poll(async () => (await notifications(app)).map((n) => n.title))
      .toEqual(['Notifications work']);
    // Dependent toggles are disabled while notifications are off.
    await page.locator('[data-setting="notifications.enabled"] [role="switch"]').click();
    await expect(
      page.locator('[data-setting="notifications.agentDone"] [role="switch"]'),
    ).toBeDisabled();
  } finally {
    await vt.dispose();
  }
});
