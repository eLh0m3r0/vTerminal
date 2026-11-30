import { describe, expect, it } from 'vitest';
import { reaches } from '../../../src/renderer/features/terminal/inputTarget';
import type { OpenSessionResult } from '@shared/ipc/services/sessions';

const result = (origin: OpenSessionResult['origin']): OpenSessionResult =>
  ({ origin, attach: { info: { pid: 1, createdAt: 1 } } }) as unknown as OpenSessionResult;

describe('held input and the session it reaches', () => {
  it('a brand-new terminal still gets what was typed right after opening it', () => {
    const target = { kind: 'first', seenBefore: false } as const;
    expect(reaches(target, result('created'))).toBe(true);
    expect(reaches(target, result('existing'))).toBe(true);
    expect(reaches(target, result('restored'))).toBe(false);
  });

  it('a terminal that was live before Reload Window never sends blind input to a new shell', () => {
    const target = { kind: 'first', seenBefore: true } as const;
    expect(reaches(target, result('existing'))).toBe(true);
    expect(reaches(target, result('created'))).toBe(false);
    expect(reaches(target, result('restored'))).toBe(false);
  });
});
