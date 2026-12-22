// Types of identity.mjs (plain Node script, imported by scripts/package.mjs and its unit test).
export const APP_ID: string;
export const CERT_NAME: string;
export const CERT_SHA1: string;
export function designatedRequirement(appId?: string, sha1?: string): string;
export function identitiesNamed(output: string, name?: string): string[];
export function parseSearchList(output: string): string[];
export function signingKeychain(
  env?: NodeJS.ProcessEnv,
  home?: string,
): { readonly path: string; readonly password: string } | null;
export function withSigningIdentity<T>(
  fn: (identity: string | null) => Promise<T> | T,
  env?: NodeJS.ProcessEnv,
): Promise<T>;
