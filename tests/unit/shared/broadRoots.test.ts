import { describe, expect, it } from 'vitest';
import { broadRemoteRoot } from '@shared/state/broadRoots';

// Local roots are decided by identity in main: tests/unit/main/workspaceRoots.test.ts.
describe('over-broad workspace roots', () => {
  it('remotely only the whole machine', () => {
    expect(broadRemoteRoot('/')).toBe('disk');
    expect(broadRemoteRoot('/root')).toBeNull();
    expect(broadRemoteRoot('/home/me')).toBeNull();
  });
});
