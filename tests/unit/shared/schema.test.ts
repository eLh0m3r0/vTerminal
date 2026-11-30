import { describe, expect, it } from 'vitest';
import * as v from '@shared/schema';

function issues(schema: v.Schema<unknown>, value: unknown): readonly v.Issue[] {
  const result = v.parse(schema, value);
  return result.ok ? [] : result.issues;
}

function ok<T>(schema: v.Schema<T>, value: unknown): T {
  const result = v.parse(schema, value);
  if (!result.ok) throw new Error(v.formatIssues(result.issues));
  return result.value;
}

describe('string', () => {
  it('accepts strings within bounds and rejects others', () => {
    const s = v.string({ min: 2, max: 4, pattern: /^[a-z]+$/ });
    expect(ok(s, 'abc')).toBe('abc');
    expect(issues(s, 'a')[0]?.message).toMatch(/at least 2/);
    expect(issues(s, 'abcde')[0]?.message).toMatch(/at most 4/);
    expect(issues(s, 'AB')[0]?.message).toMatch(/must match/);
    expect(issues(s, 3)[0]?.message).toBe('expected a string');
    expect(issues(s, undefined)[0]?.path).toBe('(root)');
  });

  it('has a default upper bound', () => {
    expect(issues(v.string(), 'x'.repeat(1_000_001))).toHaveLength(1);
    expect(ok(v.string(), '')).toBe('');
  });
});

describe('number', () => {
  it('validates finiteness, integer and range', () => {
    const n = v.number({ min: 0, max: 10, int: true });
    expect(ok(n, 5)).toBe(5);
    expect(issues(n, 5.5)[0]?.message).toBe('expected an integer');
    expect(issues(n, -1)[0]?.message).toMatch('>= 0');
    expect(issues(n, 11)[0]?.message).toMatch('<= 10');
    expect(issues(n, Number.NaN)[0]?.message).toBe('expected a finite number');
    expect(issues(n, Number.POSITIVE_INFINITY)).toHaveLength(1);
    expect(issues(n, '5')).toHaveLength(1);
    expect(ok(v.number(), -1.5)).toBe(-1.5);
  });
});

describe('boolean, literal, oneOf, unknown', () => {
  it('validates primitives', () => {
    expect(ok(v.boolean(), false)).toBe(false);
    expect(issues(v.boolean(), 0)).toHaveLength(1);
    expect(ok(v.literal('a'), 'a')).toBe('a');
    expect(ok(v.literal(null), null)).toBeNull();
    expect(issues(v.literal(1), '1')[0]?.message).toBe('expected 1');
    const e = v.oneOf(['x', 'y', 3]);
    expect(ok(e, 3)).toBe(3);
    expect(issues(e, 'z')[0]?.message).toBe('expected one of "x", "y", 3');
    const anything = { a: 1 };
    expect(ok(v.unknown(), anything)).toBe(anything);
  });
});

describe('uint8Array', () => {
  it('accepts Uint8Array (and Buffer) up to maxBytes', () => {
    expect(ok(v.uint8Array(), new Uint8Array(3))).toHaveLength(3);
    expect(ok(v.uint8Array(), Buffer.from('ab'))).toHaveLength(2);
    expect(issues(v.uint8Array({ maxBytes: 2 }), new Uint8Array(3))[0]?.message).toMatch(
      'at most 2 bytes',
    );
    expect(issues(v.uint8Array(), [1, 2])[0]?.message).toBe('expected binary data');
  });
});

describe('optional and nullable', () => {
  it('optional allows undefined only', () => {
    const o = v.optional(v.string());
    expect(o.optional).toBe(true);
    expect(ok(o, undefined)).toBeUndefined();
    expect(ok(o, 'x')).toBe('x');
    expect(issues(o, null)).toHaveLength(1);
  });

  it('nullable allows null only', () => {
    const n = v.nullable(v.number());
    expect(ok(n, null)).toBeNull();
    expect(issues(n, undefined)).toHaveLength(1);
  });
});

describe('array', () => {
  it('validates each element with indexed paths', () => {
    const a = v.array(v.number(), { max: 3 });
    expect(ok(a, [1, 2])).toEqual([1, 2]);
    expect(issues(a, [1, 'x', 'y']).map((i) => i.path)).toEqual(['[1]', '[2]']);
    expect(issues(a, [1, 2, 3, 4])[0]?.message).toMatch('at most 3 items');
    expect(issues(a, {})[0]?.message).toBe('expected an array');
  });

  it('nested paths combine', () => {
    const s = v.object({ list: v.array(v.object({ n: v.number() })) });
    expect(issues(s, { list: [{ n: 1 }, { n: 'a' }] })[0]?.path).toBe('list[1].n');
  });
});

describe('tuple', () => {
  it('checks arity including optional trailing items', () => {
    const t = v.tuple([v.string(), v.optional(v.number())]);
    expect(ok(t, ['a'])).toEqual(['a', undefined]);
    expect(ok(t, ['a', 2])).toEqual(['a', 2]);
    expect(issues(t, [])[0]?.message).toMatch('expected 1..2 items, got 0');
    expect(issues(t, ['a', 1, 2])[0]?.message).toMatch('got 3');
    expect(issues(t, ['a', 'b'])[0]?.path).toBe('[1]');
    expect(issues(t, 'a')[0]?.message).toBe('expected an argument list');
  });
});

describe('object', () => {
  const shape = { a: v.string(), b: v.optional(v.number()) };

  it('rejects unknown keys by default and reports required ones', () => {
    const o = v.object(shape);
    expect(ok(o, { a: 'x' })).toEqual({ a: 'x' });
    expect(ok(o, { a: 'x', b: 1 })).toEqual({ a: 'x', b: 1 });
    expect(issues(o, { a: 'x', c: 1 })).toEqual([{ path: 'c', message: 'unknown property' }]);
    expect(issues(o, {})).toEqual([{ path: 'a', message: 'is required' }]);
    expect(issues(o, null)[0]?.message).toBe('expected an object');
    expect(issues(o, [])[0]?.message).toBe('expected an object');
  });

  it('strips unknown keys when asked', () => {
    const o = v.object(shape, { unknownKeys: 'strip' });
    expect(ok(o, { a: 'x', c: 1 })).toEqual({ a: 'x' });
  });

  it('does not copy optional keys that are undefined', () => {
    expect(Object.keys(ok(v.object(shape), { a: 'x', b: undefined }))).toEqual(['a']);
  });

  it('ignores inherited properties', () => {
    const proto = { a: 'inherited' };
    const value = Object.create(proto) as Record<string, unknown>;
    expect(issues(v.object(shape), value)).toEqual([{ path: 'a', message: 'is required' }]);
  });
});

describe('record', () => {
  it('validates keys and values', () => {
    const r = v.record(v.number(), { maxKeys: 2, key: v.string({ pattern: /^k/ }) });
    expect(ok(r, { k1: 1 })).toEqual({ k1: 1 });
    expect(issues(r, { x: 1 })[0]?.path).toBe('x');
    expect(issues(r, { k1: 'a' })[0]?.path).toBe('k1');
    expect(issues(r, { k1: 1, k2: 2, k3: 3 })[0]?.message).toMatch('at most 2 keys');
    expect(issues(r, [])[0]?.message).toBe('expected an object');
  });
});

describe('union and tagged', () => {
  it('union picks the first matching member and reports only on total failure', () => {
    const u = v.union([v.number(), v.string()]);
    expect(ok(u, 1)).toBe(1);
    expect(ok(u, 'a')).toBe('a');
    const found = issues(u, true);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toMatch('expected');
  });

  it('tagged selects the member by its tag', () => {
    const t = v.tagged('kind', {
      a: v.object({ kind: v.literal('a'), n: v.number() }),
      b: v.object({ kind: v.literal('b') }),
    });
    expect(ok(t, { kind: 'a', n: 1 })).toEqual({ kind: 'a', n: 1 });
    expect(issues(t, { kind: 'a', n: 'x' })[0]?.path).toBe('n');
    expect(issues(t, { kind: 'c' })[0]?.path).toBe('kind');
    expect(issues(t, { kind: 'toString' })[0]?.message).toMatch('unknown kind');
    expect(issues(t, 'a')[0]?.message).toBe('expected an object');
  });
});

describe('lazy and refine', () => {
  it('lazy supports recursive schemas', () => {
    interface Tree {
      readonly children: readonly Tree[];
    }
    const tree: v.Schema<Tree> = v.lazy(() => v.object({ children: v.array(tree) }));
    expect(ok(tree, { children: [{ children: [] }] })).toEqual({ children: [{ children: [] }] });
    expect(issues(tree, { children: [{}] })[0]?.path).toBe('children[0].children');
  });

  it('refine runs only after the inner schema passed', () => {
    let calls = 0;
    const even = v.refine(v.number(), (n) => {
      calls += 1;
      return n % 2 === 0 ? null : 'must be even';
    });
    expect(ok(even, 2)).toBe(2);
    expect(issues(even, 3)[0]?.message).toBe('must be even');
    expect(issues(even, 'x')).toHaveLength(1);
    expect(calls).toBe(2);
  });
});

describe('absolutePath and id', () => {
  it('absolutePath requires a leading slash and no NUL', () => {
    expect(ok(v.absolutePath(), '/a b/ü')).toBe('/a b/ü');
    expect(issues(v.absolutePath(), 'rel')[0]?.message).toBe('must be an absolute path');
    expect(issues(v.absolutePath(), '/a\0b')[0]?.message).toBe('must not contain NUL');
    expect(issues(v.absolutePath(), '')).toHaveLength(1);
  });

  it('id is a short url-safe token', () => {
    expect(ok(v.id(), 'abc_DEF-123')).toBe('abc_DEF-123');
    for (const bad of ['', 'a b', 'a/b', 'x'.repeat(65), 'é'])
      expect(issues(v.id(), bad)).toHaveLength(1);
  });
});

describe('parse / assertValid', () => {
  it('assertValid throws a ValidationError listing all issues', () => {
    const o = v.object({ a: v.string(), b: v.number() });
    expect(v.assertValid(o, { a: 'x', b: 1 }, 'thing')).toEqual({ a: 'x', b: 1 });
    try {
      v.assertValid(o, { a: 1, b: 'x' }, 'thing');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(v.ValidationError);
      const validation = error as v.ValidationError;
      expect(validation.what).toBe('thing');
      expect(validation.issues.map((i) => i.path)).toEqual(['a', 'b']);
      expect(validation.message).toBe('thing: a: expected a string; b: expected a finite number');
    }
  });

  it('formatIssues joins path and message', () => {
    expect(
      v.formatIssues([
        { path: 'x', message: 'bad' },
        { path: 'y', message: 'worse' },
      ]),
    ).toBe('x: bad; y: worse');
  });
});

describe('schema metadata (for generated editors)', () => {
  it('describes primitive schemas and keeps it through refine', () => {
    expect(v.boolean().meta).toEqual({ kind: 'boolean' });
    expect(v.number({ min: 1, max: 9, int: true }).meta).toEqual({
      kind: 'number',
      min: 1,
      max: 9,
      int: true,
    });
    expect(v.string({ max: 5 }).meta).toEqual({ kind: 'string', min: 0, max: 5 });
    expect(v.oneOf(['a', 'b']).meta).toEqual({ kind: 'oneOf', values: ['a', 'b'] });
    expect(v.refine(v.oneOf(['x']), () => null).meta).toEqual({ kind: 'oneOf', values: ['x'] });
    const list = v.array(v.string(), { max: 3 });
    expect(list.meta?.kind === 'array' ? list.meta.item.meta?.kind : null).toBe('string');
    expect(v.record(v.boolean()).meta).toEqual({ kind: 'record' });
    expect(v.nullable(v.boolean()).meta?.kind).toBe('nullable');
    expect(v.object({}).meta).toBeUndefined();
  });
});
