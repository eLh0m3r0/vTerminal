/**
 * What each kind of host can do. The renderer uses this to *hide* actions a workspace's host
 * does not support (SPEC §3.4/§7); the Host implementations report the same objects.
 */
import type { HostCapabilities, HostKind } from './types';

export const LOCAL_CAPABILITIES: HostCapabilities = {
  trash: true,
  revealInFinder: true,
  openWithDefaultApp: true,
  watch: true,
  localPaths: true,
  addedDates: true,
};

/** Remote (SSH) hosts: permanent delete only (always confirm), no watcher, no local paths,
 * no Date Added. */
export const REMOTE_CAPABILITIES: HostCapabilities = {
  trash: false,
  revealInFinder: false,
  openWithDefaultApp: false,
  watch: false,
  localPaths: false,
  addedDates: false,
};

/** By host or workspace kind: a terminal-only workspace runs on this Mac. */
export function capabilitiesFor(kind: HostKind | 'sessions' | 'terminals'): HostCapabilities {
  return kind === 'ssh' ? REMOTE_CAPABILITIES : LOCAL_CAPABILITIES;
}
