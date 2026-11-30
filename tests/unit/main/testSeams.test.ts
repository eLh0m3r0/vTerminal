import { describe, expect, it } from 'vitest';
import { testSeams } from '../../../src/main/testSeams';

describe('test seams', () => {
  it('keep the window invisible only for an unpackaged E2E run that asks for it', () => {
    expect(testSeams({ VTERM_E2E: '1', VTERM_E2E_HIDDEN: '1' }, false).hiddenWindow).toBe(true);
    expect(testSeams({ VTERM_E2E: '1' }, false).hiddenWindow).toBe(false);
    expect(testSeams({ VTERM_E2E_HIDDEN: '1' }, false).hiddenWindow).toBe(false);
    // A packaged app ignores every seam, whatever its environment says.
    expect(testSeams({ VTERM_E2E: '1', VTERM_E2E_HIDDEN: '1' }, true).hiddenWindow).toBe(false);
  });

  it('are all off without the E2E switch', () => {
    const seams = testSeams({ VTERM_TRASH_DIR: '/tmp/x', VTERM_NATIVE_ADDON: '/tmp/a' }, false);
    expect(seams).toEqual({ trashItem: null, nativeAddon: null, hiddenWindow: false });
  });
});
