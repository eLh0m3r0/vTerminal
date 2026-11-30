/**
 * Building blocks of the typed IPC contract. A service is a named group of
 *   - invoke methods (renderer → main, request/response, `ipcRenderer.invoke`),
 *   - send methods   (renderer → main, fire-and-forget, `ipcRenderer.send`; hot paths),
 *   - events         (main → renderer, `webContents.send`).
 * Argument schemas are validated in main for every call; results are typed only.
 */
import * as v from '../schema';

export interface InvokeDef<A extends readonly unknown[], R> {
  readonly kind: 'invoke';
  readonly args: v.Schema<A>;
  /** Type-level only. */
  readonly result?: R;
}

export interface SendDef<A extends readonly unknown[]> {
  readonly kind: 'send';
  readonly args: v.Schema<A>;
}

export interface EventDef<P extends readonly unknown[]> {
  readonly kind: 'event';
  /** Type-level only. */
  readonly payload?: P;
}

type Args<S extends readonly v.Schema<unknown>[]> = { -readonly [K in keyof S]: v.Infer<S[K]> };

export function invoke<const S extends readonly v.Schema<unknown>[]>(...args: S) {
  return {
    returns<R>(): InvokeDef<Args<S>, R> {
      return { kind: 'invoke', args: v.tuple(args) };
    },
  };
}

export function send<const S extends readonly v.Schema<unknown>[]>(...args: S): SendDef<Args<S>> {
  return { kind: 'send', args: v.tuple(args) };
}

export function event<P extends readonly unknown[]>(): EventDef<P> {
  return { kind: 'event' };
}

// `any` is required here: these are upper bounds for heterogeneous method/event definitions and
// function parameter positions are contravariant, so `unknown[]` would reject concrete tuples.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyMethodDef = InvokeDef<any, any> | SendDef<any>;
export type AnyEventDef = EventDef<any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface ServiceDef {
  readonly name: string;
  readonly methods: Readonly<Record<string, AnyMethodDef>>;
  readonly events: Readonly<Record<string, AnyEventDef>>;
}

export function defineService<
  const N extends string,
  const M extends Record<string, AnyMethodDef>,
  const E extends Record<string, AnyEventDef>,
>(name: N, methods: M, events: E): { readonly name: N; readonly methods: M; readonly events: E } {
  return { name, methods, events };
}

export function channelName(service: string, member: string): string {
  return `vterm:${service}:${member}`;
}

export interface IpcErrorInfo {
  readonly code: string;
  readonly message: string;
}

/** Invoke results travel as an envelope so error codes survive the process boundary. */
export type IpcResult<R> =
  { readonly ok: true; readonly value: R } | { readonly ok: false; readonly error: IpcErrorInfo };

type MethodApi<D> =
  D extends InvokeDef<infer A, infer R>
    ? (...args: A) => Promise<IpcResult<R>>
    : D extends SendDef<infer A>
      ? (...args: A) => void
      : never;

type EventArgs<D> = D extends EventDef<infer P> ? P : never;

export type ServiceApi<S extends ServiceDef> = {
  readonly [K in keyof S['methods']]: MethodApi<S['methods'][K]>;
} & {
  on<K extends keyof S['events'] & string>(
    event: K,
    listener: (...payload: EventArgs<S['events'][K]>) => void,
  ): () => void;
};

export type ServiceImpl<S extends ServiceDef> = {
  readonly [K in keyof S['methods']]: S['methods'][K] extends InvokeDef<infer A, infer R>
    ? (...args: A) => R | Promise<R>
    : S['methods'][K] extends SendDef<infer A>
      ? (...args: A) => void
      : never;
};

export type EventPayload<S extends ServiceDef, K extends keyof S['events']> = EventArgs<
  S['events'][K]
>;
