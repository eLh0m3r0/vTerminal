/**
 * Schema versions + migrations for every persisted JSON document (state.json, settings.json,
 * daemon snapshots). `migrations[n]` upgrades a document from version n to n + 1.
 */
export type JsonObject = Record<string, unknown>;
export type Migration = (doc: JsonObject) => JsonObject;

export type MigrateResult =
  | { readonly kind: 'ok'; readonly doc: JsonObject; readonly fromVersion: number }
  | { readonly kind: 'newer'; readonly version: number }
  | { readonly kind: 'invalid'; readonly reason: string };

export interface MigrateOptions {
  readonly currentVersion: number;
  readonly migrations: Readonly<Record<number, Migration>>;
  /** Version assumed when the document has no `version` field; `null` = reject such documents. */
  readonly versionWhenMissing: number | null;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function migrateDocument(value: unknown, options: MigrateOptions): MigrateResult {
  const { currentVersion, migrations, versionWhenMissing } = options;
  if (!isJsonObject(value)) return { kind: 'invalid', reason: 'not a JSON object' };
  const raw = value.version;
  let version: number;
  if (raw === undefined) {
    if (versionWhenMissing === null) return { kind: 'invalid', reason: 'missing version' };
    version = versionWhenMissing;
  } else if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    version = raw;
  } else {
    return { kind: 'invalid', reason: 'version is not a non-negative integer' };
  }
  if (version > currentVersion) return { kind: 'newer', version };
  let doc: JsonObject = { ...value };
  for (let v = version; v < currentVersion; v += 1) {
    const step = migrations[v];
    if (!step) return { kind: 'invalid', reason: `no migration from version ${v}` };
    doc = step(doc);
  }
  return { kind: 'ok', doc: { ...doc, version: currentVersion }, fromVersion: version };
}
