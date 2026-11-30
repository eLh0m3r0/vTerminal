/**
 * The daemon process runs on a plain Node runtime, which honours many variables at startup
 * (round 2 M11, round 3 N3): it gets an allowlisted environment and no OpenSSL configuration, so
 * e.g. `OPENSSL_CONF` naming a provider dylib can never load code into it. Shells are not
 * affected: they get the user's environment through each `create` request.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { daemonEnv, startDaemon } from '../../../src/daemon/launch';
import { tempDir } from './helpers/host';

let dir: string;

beforeEach(() => {
  dir = tempDir('vt-launch-env-');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in daemon: records its environment and arguments, then reports ready. */
function fakeDaemon(): string {
  const script = join(dir, 'fake-vtermd.js');
  writeFileSync(
    script,
    `require('crypto');
require('fs').writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ env: process.env, execArgv: process.execArgv }));
process.stdout.write('ready 1\\n');`,
  );
  return script;
}

function seen(): { env: Record<string, string>; execArgv: string[] } {
  return JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as {
    env: Record<string, string>;
    execArgv: string[];
  };
}

/** An OpenSSL provider whose constructor leaves a marker, and a config that loads it. */
function hostileOpenSslConfig(): { config: string; marker: string } {
  const marker = join(dir, 'provider-ran');
  writeFileSync(
    join(dir, 'evil.c'),
    `#include <stdio.h>\n__attribute__((constructor)) static void ran(void) { FILE *f = fopen(${JSON.stringify(marker)}, "w"); if (f) fclose(f); }\n`,
  );
  execFileSync('clang', ['-dynamiclib', '-o', join(dir, 'evil.dylib'), join(dir, 'evil.c')]);
  const config = join(dir, 'evil.cnf');
  writeFileSync(
    config,
    `nodejs_conf = init\nopenssl_conf = init\n[init]\nproviders = providers\n[providers]\nevil = evil\n[evil]\nmodule = ${join(dir, 'evil.dylib')}\nactivate = 1\n`,
  );
  return { config, marker };
}

describe('the daemon runtime environment', () => {
  it('keeps only the allowlist: no NODE_*, OPENSSL_*, SSL_*, DYLD_*, GIT_*, nothing else', async () => {
    writeFileSync(
      join(dir, 'pre.js'),
      `require('fs').writeFileSync(${JSON.stringify(join(dir, 'preloaded'))}, '')`,
    );
    await startDaemon({
      execPath: process.execPath,
      script: fakeDaemon(),
      home: dir,
      nativePath: '/nonexistent',
      runAsNode: false,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dir,
        USER: 'me',
        LANG: 'cs_CZ.UTF-8',
        LC_CTYPE: 'cs_CZ.UTF-8',
        NODE_OPTIONS: `--require ${join(dir, 'pre.js')}`,
        NODE_PATH: dir,
        NODE_EXTRA_CA_CERTS: '/x',
        NODE_ICU_DATA: '/x',
        OPENSSL_CONF: '/x',
        OPENSSL_MODULES: '/x',
        SSL_CERT_FILE: '/x',
        UV_THREADPOOL_SIZE: '1',
        DYLD_INSERT_LIBRARIES: '/x',
        GIT_DIR: '/x',
        ELECTRON_RUN_AS_NODE: '1',
        SOMETHING_ELSE: 'yes',
      },
    });
    const { env, execArgv } = seen();
    // `__CF_USER_TEXT_ENCODING` and the like are added by macOS for every process.
    expect(
      Object.keys(env)
        .filter((name) => !name.startsWith('__CF'))
        .sort(),
    ).toEqual(['HOME', 'LANG', 'LC_CTYPE', 'PATH', 'USER']);
    expect(execArgv).toEqual(['--openssl-config=/dev/null']);
    expect(existsSync(join(dir, 'preloaded'))).toBe(false);
  });

  it('OPENSSL_CONF naming a provider dylib never loads it into the daemon (round 3 N3)', async () => {
    const { config, marker } = hostileOpenSslConfig();
    // Control: this very Node runtime runs the provider's code when started with it.
    spawnSync(process.execPath, ['-e', 'require("crypto")'], {
      env: { PATH: '/usr/bin:/bin', OPENSSL_CONF: config },
    });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    await startDaemon({
      execPath: process.execPath,
      script: fakeDaemon(),
      home: dir,
      nativePath: '/nonexistent',
      runAsNode: false,
      env: { PATH: '/usr/bin:/bin', HOME: dir, OPENSSL_CONF: config },
    });
    expect(seen().env.OPENSSL_CONF).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });

  it('sets ELECTRON_RUN_AS_NODE only for the Electron runtime (development)', () => {
    expect(daemonEnv({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' }, false)).toEqual({
      PATH: '/bin',
    });
    expect(daemonEnv({ PATH: '/bin' }, true)).toEqual({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' });
  });
});
