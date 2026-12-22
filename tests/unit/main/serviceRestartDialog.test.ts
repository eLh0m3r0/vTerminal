/** The question about a session service of another version (src/main/services/dialogs.ts). */
import '@shared/i18n/all';
import { describe, expect, it, vi } from 'vitest';
import { createTranslator } from '@shared/i18n';

vi.mock('electron', () => ({ dialog: {} }));
const { restartServiceOptions } = await import('../../../src/main/services/dialogs');

const { t } = createTranslator('en');

describe('restart the session service?', () => {
  it('after an update (another build) or a move, Enter and Escape keep the programs running', () => {
    for (const reason of ['build', 'moved'] as const) {
      const options = restartServiceOptions(t, reason);
      expect(options.buttons).toEqual(['Restart Session Service', 'Not Now']);
      expect(options.buttons[options.defaultId]).toBe('Not Now');
      expect(options.buttons[options.cancelId]).toBe('Not Now');
    }
    expect(restartServiceOptions(t, 'build').message).toBe(t('sessions.service.outdated'));
  });

  it('another protocol cannot be used at all: restarting stays the default, Escape declines', () => {
    const options = restartServiceOptions(t, 'protocol');
    expect(options.buttons[options.defaultId]).toBe('Restart Session Service');
    expect(options.buttons[options.cancelId]).toBe('Not Now');
    expect(options.detail).toBe(t('sessions.service.mismatchDetail'));
  });
});
