import { describe, expect, it } from 'vitest';
import { HostError, type Host, type HostWatcher, type WatchListener } from '@shared/host/types';
import { LOCAL_CAPABILITIES, REMOTE_CAPABILITIES } from '@shared/host/capabilities';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { testHost } from './helpers/host';

interface FakeWatch {
  readonly root: string;
  readonly listener: WatchListener;
  readonly onError: (error: HostError) => void;
  closed: boolean;
}

/** A host whose watchers are recorded instead of started. */
function fakeHost(id = 'local', canWatch = true): { host: Host; watches: FakeWatch[] } {
  const watches: FakeWatch[] = [];
  const base = testHost();
  const host: Host = {
    id,
    kind: base.kind,
    fs: base.fs,
    capabilities: canWatch ? LOCAL_CAPABILITIES : REMOTE_CAPABILITIES,
    exec: (file, args, options) => base.exec(file, args, options),
    spawnTerminal: (request) => base.spawnTerminal(request),
    watch: (root, listener, onError): HostWatcher => {
      const watch: FakeWatch = { root, listener, onError, closed: false };
      watches.push(watch);
      return {
        close: () => {
          watch.closed = true;
        },
      };
    },
  };
  return { host, watches };
}

describe('RootWatchers', () => {
  it('shares one watcher per host and root and closes it with the last subscriber', () => {
    const watchers = new RootWatchers();
    const { host, watches } = fakeHost();
    const a: string[][] = [];
    const b: string[][] = [];
    const first = watchers.subscribe(
      host,
      '/ws',
      (paths) => a.push([...paths]),
      () => undefined,
    );
    const second = watchers.subscribe(
      host,
      '/ws',
      (paths) => b.push([...paths]),
      () => undefined,
    );
    const other = watchers.subscribe(
      host,
      '/other',
      () => undefined,
      () => undefined,
    );
    expect(watches.map((watch) => watch.root)).toEqual(['/ws', '/other']);
    watches[0]?.listener(['/ws/x']);
    expect(a).toEqual([['/ws/x']]);
    expect(b).toEqual([['/ws/x']]);
    first.close();
    first.close();
    expect(watches[0]?.closed).toBe(false);
    watches[0]?.listener(['/ws/y']);
    expect(a).toHaveLength(1);
    second.close();
    expect(watches[0]?.closed).toBe(true);
    expect(watchers.watchedRoots()).toEqual(['local\0/other']);
    other.close();
    expect(watchers.watchedRoots()).toEqual([]);
  });

  it('keeps hosts apart and refuses hosts that cannot watch', () => {
    const watchers = new RootWatchers();
    const one = fakeHost('one');
    const two = fakeHost('two');
    watchers.subscribe(
      one.host,
      '/ws',
      () => undefined,
      () => undefined,
    );
    watchers.subscribe(
      two.host,
      '/ws',
      () => undefined,
      () => undefined,
    );
    expect(one.watches).toHaveLength(1);
    expect(two.watches).toHaveLength(1);
    const remote = fakeHost('ssh:x', false);
    expect(() =>
      watchers.subscribe(
        remote.host,
        '/ws',
        () => undefined,
        () => undefined,
      ),
    ).toThrow(HostError);
    expect(remote.watches).toHaveLength(0);
    watchers.dispose();
    expect(one.watches[0]?.closed).toBe(true);
    expect(two.watches[0]?.closed).toBe(true);
  });

  it('a failing watcher detaches every subscriber once; subscribing again starts a new one', () => {
    const watchers = new RootWatchers();
    const { host, watches } = fakeHost();
    const errors: string[] = [];
    const subscription = watchers.subscribe(
      host,
      '/ws',
      () => undefined,
      () => errors.push('a'),
    );
    watchers.subscribe(
      host,
      '/ws',
      () => undefined,
      () => errors.push('b'),
    );
    watches[0]?.onError(new HostError('not-found', 'gone', '/ws'));
    watches[0]?.onError(new HostError('not-found', 'gone again', '/ws'));
    expect(errors).toEqual(['a', 'b']);
    expect(watches[0]?.closed).toBe(true);
    subscription.close();
    watchers.subscribe(
      host,
      '/ws',
      () => undefined,
      () => undefined,
    );
    expect(watches).toHaveLength(2);
    expect(watches[1]?.closed).toBe(false);
  });
});
