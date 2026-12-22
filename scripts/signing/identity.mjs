// vTerminal's release signing identity and the keychain plumbing scripts/package.mjs uses.
//
// Releases are signed with one self-signed certificate (scripts/signing/create-certificate.sh),
// kept outside the repository. Its SHA-1 is pinned here: a build signed with any other
// certificate could not update installed copies (Squirrel.Mac checks the update against the
// running app's designated requirement), so packaging refuses it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const APP_ID = 'dev.vterminal.app';
export const CERT_NAME = 'vTerminal';
export const CERT_SHA1 = 'C2320C9998CE13591D4930AC6AF348099B77FC70';

/** The designated requirement of the signed app: its identifier and our certificate. */
export function designatedRequirement(appId = APP_ID, sha1 = CERT_SHA1) {
  return `identifier "${appId}" and certificate root = H"${sha1.toLowerCase()}"`;
}

/** SHA-1 hashes of the code-signing identities named `name` in `security find-identity` output. */
export function identitiesNamed(output, name = CERT_NAME) {
  const hashes = [];
  for (const match of output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]*)"/gm)) {
    if (match[2] === name && match[1] !== undefined && !hashes.includes(match[1]))
      hashes.push(match[1]);
  }
  return hashes;
}

/** Keychain paths of `security list-keychains` output. */
export function parseSearchList(output) {
  return output
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter((line) => line !== '');
}

/**
 * Where the signing keychain is: `VTERM_SIGNING_KEYCHAIN` + `VTERM_SIGNING_KEYCHAIN_PASSWORD`
 * (the release workflow's temporary keychain), else the local one made by
 * create-certificate.sh in ~/.vterminal-signing. Null when there is none (contributors: the
 * build is ad-hoc signed and cannot update itself).
 */
export function signingKeychain(env = process.env, home = homedir()) {
  if (env.VTERM_SIGNING_KEYCHAIN) {
    if (!env.VTERM_SIGNING_KEYCHAIN_PASSWORD)
      throw new Error('VTERM_SIGNING_KEYCHAIN is set without VTERM_SIGNING_KEYCHAIN_PASSWORD');
    return { path: env.VTERM_SIGNING_KEYCHAIN, password: env.VTERM_SIGNING_KEYCHAIN_PASSWORD };
  }
  const dir = join(home, '.vterminal-signing');
  const path = join(dir, 'vterminal-signing.keychain-db');
  const passwordFile = join(dir, 'keychain-password');
  if (!existsSync(path) || !existsSync(passwordFile)) return null;
  return { path, password: readFileSync(passwordFile, 'utf8').trim() };
}

const security = (args) => execFileSync('/usr/bin/security', args, { encoding: 'utf8' });

/**
 * Runs `fn(identity)` with the signing keychain unlocked and on the user's keychain search list
 * (codesign finds identities only there), then puts the search list back as it was. Without a
 * keychain `fn(null)` runs unchanged.
 */
export async function withSigningIdentity(fn, env = process.env) {
  const keychain = signingKeychain(env);
  if (keychain === null) return fn(null);
  const before = parseSearchList(security(['list-keychains', '-d', 'user']));
  security(['unlock-keychain', '-p', keychain.password, keychain.path]);
  const hashes = identitiesNamed(security(['find-identity', '-p', 'codesigning', keychain.path]));
  if (hashes.length !== 1)
    throw new Error(
      `${keychain.path}: expected one "${CERT_NAME}" identity, found ${hashes.length}`,
    );
  const [identity] = hashes;
  if (identity !== CERT_SHA1)
    throw new Error(
      `${keychain.path}: the "${CERT_NAME}" certificate is ${identity}, not the pinned ${CERT_SHA1} ` +
        '(scripts/signing/identity.mjs); updates signed with it would be refused by installed copies',
    );
  security([
    'list-keychains',
    '-d',
    'user',
    '-s',
    ...before.filter((p) => p !== keychain.path),
    keychain.path,
  ]);
  try {
    return await fn(identity);
  } finally {
    security(['list-keychains', '-d', 'user', '-s', ...before]);
  }
}
