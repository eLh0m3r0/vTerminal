/**
 * Round 2 Low (store/ui.ts:79): toast coalescing ignored the parameters — "Save All" with two
 * failures named only the last file "(2)", and "Undo (2)" undid only the last operation.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { pushToast, useUi } from '../../../src/renderer/store/ui';

const toasts = (): ReturnType<typeof useUi.getState>['toasts'] => useUi.getState().toasts;

beforeEach(() => {
  useUi.setState({ toasts: [] });
});

describe('toast coalescing', () => {
  it('only identical notices coalesce (key and parameters)', () => {
    pushToast({
      level: 'error',
      key: 'editor.saveFailed',
      params: { name: 'a.txt', message: 'x' },
    });
    pushToast({
      level: 'error',
      key: 'editor.saveFailed',
      params: { name: 'b.txt', message: 'x' },
    });
    expect(toasts().map((toast) => [toast.params?.name, toast.count])).toEqual([
      ['a.txt', undefined],
      ['b.txt', undefined],
    ]);
    pushToast({
      level: 'error',
      key: 'editor.saveFailed',
      params: { message: 'x', name: 'b.txt' },
    });
    expect(toasts().map((toast) => [toast.params?.name, toast.count])).toEqual([
      ['a.txt', undefined],
      ['b.txt', 2],
    ]);
  });

  it('a toast with an action is never counted: a different one stacks, the same one replaces', () => {
    const undone: string[] = [];
    const push = (name: string, key: 'explorer.done.trashedOne' | 'explorer.done.undone'): void => {
      pushToast({
        level: 'info',
        key,
        params: { name },
        action: {
          key: 'explorer.actions.undo',
          run: () => {
            undone.push(name);
          },
        },
      });
    };
    push('a.txt', 'explorer.done.trashedOne');
    push('b.txt', 'explorer.done.trashedOne');
    expect(toasts().map((toast) => [toast.params?.name, toast.count])).toEqual([
      ['a.txt', undefined],
      ['b.txt', undefined],
    ]);
    // Round 3, N21: each keeps its own Undo, and each undoes exactly its operation.
    expect(toasts().map((toast) => toast.action !== undefined)).toEqual([true, true]);
    toasts()[1]?.action?.run();
    toasts()[0]?.action?.run();
    expect(undone).toEqual(['b.txt', 'a.txt']);
    // The very same notice again replaces the one on screen (no "(2)" over one Undo).
    push('b.txt', 'explorer.done.trashedOne');
    expect(toasts().map((toast) => [toast.params?.name, toast.count])).toEqual([
      ['a.txt', undefined],
      ['b.txt', undefined],
    ]);
  });

  it('identical plain texts still coalesce', () => {
    pushToast({ level: 'info', text: 'Copied' });
    pushToast({ level: 'info', text: 'Copied' });
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]?.count).toBe(2);
  });
});
