/** Agent CLI detection by process name (SPEC §4.1). */

export const DEFAULT_AGENT_NAMES = ['claude', 'codex', 'gemini', 'aider', 'opencode'] as const;

/**
 * Runtimes that launch agents as scripts: their process name says nothing, so main looks at the
 * other processes of the terminal's foreground group (e.g. `node` → `…/bin/codex`).
 */
export const INTERPRETERS = new Set([
  'node',
  'bun',
  'deno',
  'python',
  'python3',
  'ruby',
  'npx',
  'npm',
  'pnpm',
  'yarn',
]);

/**
 * Canonical process name: basename, without a login-shell "-" prefix, a ".exe" suffix (the
 * Claude Code native binary is called claude.exe) or a "python3.12"-style version, lowercased.
 */
export function canonicalProcessName(name: string): string {
  if (typeof name !== 'string') return '';
  let base = name.slice(name.lastIndexOf('/') + 1).trim();
  if (base.startsWith('-')) base = base.slice(1);
  base = base.replace(/\.(exe|js|mjs|cjs)$/i, '');
  return base.toLowerCase();
}

export function isInterpreter(name: string): boolean {
  const canonical = canonicalProcessName(name).replace(/[\d.]+$/, '');
  return INTERPRETERS.has(canonical);
}

/** The configured agent a process name belongs to, or null. */
export function matchAgent(name: string | null, agentNames: readonly string[]): string | null {
  if (!name) return null;
  const canonical = canonicalProcessName(name);
  for (const agent of agentNames) {
    const wanted = canonicalProcessName(agent);
    if (wanted && canonical === wanted) return wanted;
  }
  return null;
}

/** Status-protocol app ids mapped to the process name they correspond to. */
const APP_IDS: Readonly<Record<string, string>> = { 'claude-code': 'claude' };

export function agentFromApp(app: string | undefined): string | null {
  if (!app) return null;
  return APP_IDS[app] ?? canonicalProcessName(app);
}

/** Proper product names (not translated); unknown agents show their process name. */
const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  aider: 'Aider',
  opencode: 'opencode',
};

export function agentDisplayName(agent: string): string {
  return DISPLAY_NAMES[agent] ?? agent;
}
