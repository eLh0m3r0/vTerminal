import type { BridgeResult, BridgeStatus } from '../../usage/limits';
import type { UsageSummary } from '../../usage/types';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

/** Claude Code / Codex usage from their local logs (see src/main/services/usage). */
export const usageService = defineService(
  'usage',
  {
    /** The last summary, or null before the first read. */
    summary: invoke().returns<UsageSummary | null>(),
    /** Reads the local files now (no network) and returns the fresh summary; null while hidden. */
    refresh: invoke().returns<UsageSummary | null>(),
    /** The status item is visible (true) or not (false): main reads and watches only while true. */
    watch: send(v.boolean()),
    /** Whether Claude Code's status line is wired to vTerminal's limits hook (reads only). */
    bridgeStatus: invoke().returns<BridgeStatus>(),
    /** Opt-in: sets Claude Code's statusLine to the hook (explicit user action). */
    bridgeInstall: invoke().returns<BridgeResult>(),
    /** Restores the previous statusLine. */
    bridgeUninstall: invoke().returns<BridgeResult>(),
  },
  {
    changed: event<[summary: UsageSummary]>(),
  },
);
