/**
 * Hand-made synthetic log lines in the shape Claude Code and Codex write. Every text is made
 * up; no real transcript content is ever used in tests.
 */
export interface ClaudeLineOptions {
  readonly at: string;
  readonly id?: string | null;
  readonly request?: string | null;
  readonly model?: string;
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export function claudeLine(options: ClaudeLineOptions): string {
  return JSON.stringify({
    parentUuid: 'p-1',
    type: 'assistant',
    timestamp: options.at,
    ...(options.request === null ? {} : { requestId: options.request ?? 'req_synthetic_1' }),
    message: {
      ...(options.id === null ? {} : { id: options.id ?? 'msg_synthetic_1' }),
      type: 'message',
      role: 'assistant',
      model: options.model ?? 'claude-test-model',
      content: [{ type: 'text', text: 'synthetic reply text' }],
      usage: {
        input_tokens: options.input ?? 10,
        output_tokens: options.output ?? 20,
        cache_creation_input_tokens: options.cacheWrite ?? 30,
        cache_read_input_tokens: options.cacheRead ?? 40,
        service_tier: 'standard',
      },
    },
  });
}

export function claudeUserLine(at: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp: at,
    message: { role: 'user', content: 'synthetic question mentioning "usage" and "assistant"' },
  });
}

export function claudeLimitLine(at: string, resetsAtSeconds: number, kind = 'five_hour'): string {
  return JSON.stringify({
    type: 'system',
    timestamp: at,
    quotaLimits: { resetsAt: resetsAtSeconds, rateLimitType: kind },
  });
}

export function claudeApiLimitLine(at: string, resetsAtSeconds: number): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: at,
    isApiErrorMessage: true,
    apiErrorParams: { rate_limit_info: { resetsAt: resetsAtSeconds, rateLimitType: 'seven_day' } },
  });
}

export interface CodexLineOptions {
  readonly at: string;
  readonly input?: number;
  readonly cached?: number;
  readonly output?: number;
  readonly primary?: { used: number; resetsAt: number } | null;
  readonly secondary?: { used: number; resetsAt: number } | null;
  readonly plan?: string;
}

export function codexLine(options: CodexLineOptions): string {
  const usage = {
    input_tokens: options.input ?? 1000,
    cached_input_tokens: options.cached ?? 400,
    output_tokens: options.output ?? 100,
    reasoning_output_tokens: 10,
    total_tokens: (options.input ?? 1000) + (options.output ?? 100),
  };
  const window = (value: { used: number; resetsAt: number } | null | undefined, minutes: number) =>
    value ? { used_percent: value.used, window_minutes: minutes, resets_at: value.resetsAt } : null;
  return JSON.stringify({
    timestamp: options.at,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: usage, last_token_usage: usage, model_context_window: 200000 },
      rate_limits: {
        primary: window(options.primary, 300),
        secondary: window(options.secondary, 10080),
        plan_type: options.plan ?? 'plus',
      },
    },
  });
}

export function codexMessageLine(at: string): string {
  return JSON.stringify({
    timestamp: at,
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'synthetic' }],
    },
  });
}
