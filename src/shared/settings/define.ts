import type { Schema } from '../schema';

export interface SettingDefinition<T> {
  readonly schema: Schema<T>;
  readonly default: T;
}

export function setting<T>(schema: Schema<T>, defaultValue: NoInfer<T>): SettingDefinition<T> {
  return { schema, default: defaultValue };
}
