/**
 * Message dictionaries. English is the source of truth for the shape; every other locale must
 * provide exactly the same keys (enforced by the type system and by a parity unit test).
 *
 * Leaves are strings with `{name}` placeholders, or plural messages selected with
 * Intl.PluralRules on the `count` parameter.
 */
export interface PluralMessage {
  readonly $plural: {
    readonly zero?: string;
    readonly one?: string;
    readonly two?: string;
    readonly few?: string;
    readonly many?: string;
    readonly other: string;
  };
}

export type MessageLeaf = string | PluralMessage;

export interface MessageTree {
  readonly [key: string]: MessageLeaf | MessageTree;
}

/** Same keys as `T`, any string values (used to type translations of the English source). */
export type LocaleOf<T> = T extends string
  ? string
  : T extends PluralMessage
    ? PluralMessage
    : { readonly [K in keyof T]: LocaleOf<T[K]> };

type Join<A extends string, B extends string> = `${A}.${B}`;

/** Dotted paths of all leaves of a message tree. */
export type MessagePaths<T> = {
  [K in keyof T & string]: T[K] extends MessageLeaf ? K : Join<K, MessagePaths<T[K]>>;
}[keyof T & string];

export type MessageParams = Readonly<Record<string, string | number>>;

export function plural(forms: PluralMessage['$plural']): PluralMessage {
  return { $plural: forms };
}

export function isPluralMessage(value: unknown): value is PluralMessage {
  return typeof value === 'object' && value !== null && '$plural' in value;
}
