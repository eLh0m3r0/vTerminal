/**
 * Minimal runtime schema validation with static type inference.
 *
 * Used to validate everything that crosses a trust or persistence boundary: IPC arguments in
 * main, daemon protocol messages, state.json and settings.json. Deliberately tiny and
 * dependency-free so it can be bundled into the sandboxed preload and the daemon.
 */

export interface Issue {
  readonly path: string;
  readonly message: string;
}

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly Issue[] };

const INVALID: unique symbol = Symbol('invalid');
type Invalid = typeof INVALID;

type Checker<T> = (value: unknown, path: string, issues: Issue[]) => T | Invalid;

export interface Schema<T> {
  readonly description: string;
  /** Internal: validates and returns the (possibly normalised) value or records issues. */
  readonly check: Checker<T>;
  readonly optional?: boolean;
  /** Structural facts for generated UIs (e.g. the settings editor); absent for composite schemas. */
  readonly meta?: SchemaMeta;
}

/** What a schema accepts, as far as a generic editor needs to know. */
export type SchemaMeta =
  | { readonly kind: 'string'; readonly min: number; readonly max: number }
  | { readonly kind: 'number'; readonly min: number; readonly max: number; readonly int: boolean }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'oneOf'; readonly values: readonly (string | number)[] }
  | { readonly kind: 'array'; readonly item: Schema<unknown>; readonly max: number }
  | { readonly kind: 'record' }
  | { readonly kind: 'nullable'; readonly inner: Schema<unknown> };

export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly optional: true;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

function schema<T>(description: string, check: Checker<T>, meta?: SchemaMeta): Schema<T> {
  return meta ? { description, check, meta } : { description, check };
}

function fail(issues: Issue[], path: string, message: string): Invalid {
  issues.push({ path: path || '(root)', message });
  return INVALID;
}

export function parse<T>(s: Schema<T>, value: unknown): ParseResult<T> {
  const issues: Issue[] = [];
  const result = s.check(value, '', issues);
  if (result === INVALID || issues.length > 0) return { ok: false, issues };
  return { ok: true, value: result };
}

export class ValidationError extends Error {
  constructor(
    readonly what: string,
    readonly issues: readonly Issue[],
  ) {
    super(`${what}: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.name = 'ValidationError';
  }
}

/** Like {@link parse} but throws a {@link ValidationError}. */
export function assertValid<T>(s: Schema<T>, value: unknown, what: string): T {
  const result = parse(s, value);
  if (!result.ok) throw new ValidationError(what, result.issues);
  return result.value;
}

export function formatIssues(issues: readonly Issue[]): string {
  return issues.map((i) => `${i.path}: ${i.message}`).join('; ');
}

const join = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;

interface StringOptions {
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: RegExp;
}

export function string(options: StringOptions = {}): Schema<string> {
  const { min = 0, max = 1_000_000, pattern } = options;
  return schema(
    'string',
    (value, path, issues) => {
      if (typeof value !== 'string') return fail(issues, path, 'expected a string');
      if (value.length < min) return fail(issues, path, `must be at least ${min} characters`);
      if (value.length > max) return fail(issues, path, `must be at most ${max} characters`);
      if (pattern && !pattern.test(value)) return fail(issues, path, `must match ${pattern}`);
      return value;
    },
    { kind: 'string', min, max },
  );
}

interface NumberOptions {
  readonly min?: number;
  readonly max?: number;
  readonly int?: boolean;
}

export function number(options: NumberOptions = {}): Schema<number> {
  const { min = -Number.MAX_VALUE, max = Number.MAX_VALUE, int = false } = options;
  return schema(
    int ? 'integer' : 'number',
    (value, path, issues) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fail(issues, path, 'expected a finite number');
      }
      if (int && !Number.isInteger(value)) return fail(issues, path, 'expected an integer');
      if (value < min) return fail(issues, path, `must be >= ${min}`);
      if (value > max) return fail(issues, path, `must be <= ${max}`);
      return value;
    },
    { kind: 'number', min, max, int },
  );
}

export function boolean(): Schema<boolean> {
  return schema(
    'boolean',
    (value, path, issues) =>
      typeof value === 'boolean' ? value : fail(issues, path, 'expected a boolean'),
    { kind: 'boolean' },
  );
}

export function literal<const T extends string | number | boolean | null>(expected: T): Schema<T> {
  return schema(JSON.stringify(expected), (value, path, issues) =>
    value === expected ? expected : fail(issues, path, `expected ${JSON.stringify(expected)}`),
  );
}

export function oneOf<const T extends readonly (string | number)[]>(values: T): Schema<T[number]> {
  const allowed = new Set<unknown>(values);
  return schema(
    values.map((v) => JSON.stringify(v)).join(' | '),
    (value, path, issues) =>
      allowed.has(value)
        ? (value as T[number])
        : fail(issues, path, `expected one of ${values.map((v) => JSON.stringify(v)).join(', ')}`),
    { kind: 'oneOf', values },
  );
}

export function unknown(): Schema<unknown> {
  return schema('unknown', (value) => value);
}

export function uint8Array(options: { readonly maxBytes?: number } = {}): Schema<Uint8Array> {
  const { maxBytes = 512 * 1024 * 1024 } = options;
  return schema('Uint8Array', (value, path, issues) => {
    if (!(value instanceof Uint8Array)) return fail(issues, path, 'expected binary data');
    if (value.byteLength > maxBytes) return fail(issues, path, `must be at most ${maxBytes} bytes`);
    return value;
  });
}

export function optional<T>(inner: Schema<T>): OptionalSchema<T> {
  return {
    description: `${inner.description}?`,
    optional: true,
    check: (value, path, issues) =>
      value === undefined ? undefined : inner.check(value, path, issues),
  };
}

export function nullable<T>(inner: Schema<T>): Schema<T | null> {
  return schema(
    `${inner.description} | null`,
    (value, path, issues) => (value === null ? null : inner.check(value, path, issues)),
    { kind: 'nullable', inner },
  );
}

export function array<T>(item: Schema<T>, options: { readonly max?: number } = {}): Schema<T[]> {
  const { max = 100_000 } = options;
  return schema(
    `${item.description}[]`,
    (value, path, issues) => {
      if (!Array.isArray(value)) return fail(issues, path, 'expected an array');
      if (value.length > max) return fail(issues, path, `must have at most ${max} items`);
      const out: T[] = [];
      let bad = false;
      for (let index = 0; index < value.length; index += 1) {
        const r = item.check(value[index], join(path, index), issues);
        if (r === INVALID) bad = true;
        else out.push(r);
      }
      return bad ? INVALID : out;
    },
    { kind: 'array', item, max },
  );
}

type TupleOut<T extends readonly Schema<unknown>[]> = { -readonly [K in keyof T]: Infer<T[K]> };

export function tuple<const T extends readonly Schema<unknown>[]>(items: T): Schema<TupleOut<T>> {
  const required = items.filter((s) => !s.optional).length;
  return schema(`[${items.map((s) => s.description).join(', ')}]`, (value, path, issues) => {
    if (!Array.isArray(value)) return fail(issues, path, 'expected an argument list');
    if (value.length < required || value.length > items.length) {
      return fail(issues, path, `expected ${required}..${items.length} items, got ${value.length}`);
    }
    const out: unknown[] = [];
    let bad = false;
    for (let index = 0; index < items.length; index += 1) {
      const r = (items[index] as Schema<unknown>).check(value[index], join(path, index), issues);
      if (r === INVALID) bad = true;
      else out.push(r);
    }
    return bad ? INVALID : (out as TupleOut<T>);
  });
}

type Shape = Record<string, Schema<unknown>>;
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: S[K] extends OptionalSchema<unknown> ? K : never;
}[keyof S];
type RequiredKeys<S extends Shape> = Exclude<keyof S, OptionalKeys<S>>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
export type ObjectOut<S extends Shape> = Simplify<
  { [K in RequiredKeys<S>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> }
>;

interface ObjectOptions {
  /** `reject` (default): unknown keys are an error. `strip`: they are dropped. */
  readonly unknownKeys?: 'reject' | 'strip';
}

export function object<S extends Shape>(
  shape: S,
  options: ObjectOptions = {},
): Schema<ObjectOut<S>> {
  const { unknownKeys = 'reject' } = options;
  const keys = Object.keys(shape);
  return schema('object', (value, path, issues) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return fail(issues, path, 'expected an object');
    }
    const input = value as Record<string, unknown>;
    if (unknownKeys === 'reject') {
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(shape, key)) fail(issues, join(path, key), 'unknown property');
      }
    }
    const out: Record<string, unknown> = {};
    let bad = false;
    for (const key of keys) {
      const s = shape[key] as Schema<unknown>;
      const raw = Object.hasOwn(input, key) ? input[key] : undefined;
      if (raw === undefined && !s.optional) {
        fail(issues, join(path, key), 'is required');
        bad = true;
        continue;
      }
      const r = s.check(raw, join(path, key), issues);
      if (r === INVALID) bad = true;
      else if (r !== undefined) out[key] = r;
    }
    return bad || issues.length > 0 ? INVALID : (out as ObjectOut<S>);
  });
}

export function record<T>(
  valueSchema: Schema<T>,
  options: { readonly maxKeys?: number; readonly key?: Schema<string> } = {},
): Schema<Record<string, T>> {
  const { maxKeys = 10_000, key = string({ max: 500 }) } = options;
  return schema(
    `Record<string, ${valueSchema.description}>`,
    (value, path, issues) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return fail(issues, path, 'expected an object');
      }
      const entries = Object.entries(value);
      if (entries.length > maxKeys) return fail(issues, path, `must have at most ${maxKeys} keys`);
      const out: Record<string, T> = {};
      let bad = false;
      for (const [k, v] of entries) {
        if (key.check(k, join(path, k), issues) === INVALID) {
          bad = true;
          continue;
        }
        const r = valueSchema.check(v, join(path, k), issues);
        if (r === INVALID) bad = true;
        else out[k] = r;
      }
      return bad ? INVALID : out;
    },
    { kind: 'record' },
  );
}

type UnionOut<T extends readonly Schema<unknown>[]> = Infer<T[number]>;

/** First matching member wins. Issues are reported only when no member matches. */
export function union<const T extends readonly Schema<unknown>[]>(members: T): Schema<UnionOut<T>> {
  return schema(members.map((m) => m.description).join(' | '), (value, path, issues) => {
    for (const member of members) {
      const scratch: Issue[] = [];
      const r = member.check(value, path, scratch);
      if (r !== INVALID && scratch.length === 0) return r as UnionOut<T>;
    }
    return fail(issues, path, `expected ${members.map((m) => m.description).join(' | ')}`);
  });
}

/**
 * Discriminated union on a string tag: picks the member by `value[tag]`, which gives precise
 * error messages for the chosen member instead of "matched nothing".
 */
export function tagged<const K extends string, const M extends Record<string, Schema<unknown>>>(
  tag: K,
  members: M,
): Schema<Infer<M[keyof M]>> {
  return schema(`tagged(${tag})`, (value, path, issues) => {
    if (typeof value !== 'object' || value === null)
      return fail(issues, path, 'expected an object');
    const t = (value as Record<string, unknown>)[tag];
    if (typeof t !== 'string' || !Object.hasOwn(members, t)) {
      return fail(issues, join(path, tag), `unknown ${tag} ${JSON.stringify(t)}`);
    }
    return (members[t] as Schema<Infer<M[keyof M]>>).check(value, path, issues);
  });
}

export function lazy<T>(get: () => Schema<T>): Schema<T> {
  let cached: Schema<T> | undefined;
  return schema('lazy', (value, path, issues) => {
    cached ??= get();
    return cached.check(value, path, issues);
  });
}

export function refine<T>(inner: Schema<T>, predicate: (value: T) => string | null): Schema<T> {
  return schema(
    inner.description,
    (value, path, issues) => {
      const r = inner.check(value, path, issues);
      if (r === INVALID) return INVALID;
      const problem = predicate(r);
      return problem === null ? r : fail(issues, path, problem);
    },
    inner.meta,
  );
}

/** Absolute POSIX path without NUL bytes. */
export function absolutePath(): Schema<string> {
  return refine(string({ min: 1, max: 4096 }), (p) =>
    !p.startsWith('/')
      ? 'must be an absolute path'
      : p.includes('\0')
        ? 'must not contain NUL'
        : null,
  );
}

/**
 * Why `path` is not a canonical absolute POSIX path, or null when it is: it must start with "/",
 * contain no NUL, no empty segment ("//", a trailing "/" except for "/" itself) and no "." or
 * ".." segment. A canonical path means the same file whatever directory it is resolved from, so
 * "is it inside the root" is a plain prefix test (symlinks aside — see the main-process checks).
 */
export function canonicalPathProblem(path: string): string | null {
  if (!path.startsWith('/')) return 'must be an absolute path';
  if (path.includes('\0')) return 'must not contain NUL';
  if (path === '/') return null;
  for (const segment of path.slice(1).split('/')) {
    if (segment === '') return 'must not contain empty segments or a trailing slash';
    if (segment === '.' || segment === '..') return 'must not contain "." or ".." segments';
  }
  return null;
}

/**
 * Canonical absolute POSIX path ({@link canonicalPathProblem}). Every path that crosses the IPC
 * boundary uses this; persisted files use the more lenient {@link absolutePath}.
 */
export function canonicalPath(): Schema<string> {
  return refine(string({ min: 1, max: 4096 }), canonicalPathProblem);
}

/** Identifier used for workspaces, tabs, panes, items and sessions. */
export function id(): Schema<string> {
  return string({ min: 1, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
}
