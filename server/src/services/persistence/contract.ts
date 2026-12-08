// Internal SQL only. Bind every untrusted value; never interpolate request input.
export type SqlValue = string | number | null;
export type SqlRow = Record<string, unknown>;
export interface SqlCommand {
  readonly sql: string;
  readonly params?: readonly SqlValue[];
  // rows: SELECT / RETURNING; write: INSERT / UPDATE / DELETE without RETURNING.
  readonly mode: 'rows' | 'write';
}
export interface SqlResult {
  readonly rows: readonly SqlRow[];
  // Only write commands expose changes; a rows command may use RETURNING.
  readonly changes: number | null;
}
export interface AsyncSqlAdapter {
  execute(command: SqlCommand): Promise<SqlResult>;
  // One atomic unit, ordered results. Never split a batch or retry writes implicitly.
  batch(commands: readonly SqlCommand[]): Promise<readonly SqlResult[]>;
}
export function parameters(command: SqlCommand): SqlValue[] {
  const values = [...(command.params ?? [])];
  for (const value of values) {
    if (value !== null && typeof value !== 'string' &&
        (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new TypeError('INVALID_SQL_PARAMETER');
    }
  }
  return values;
}
export function affectedRows(value: unknown): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new Error('INVALID_SQL_CHANGE_COUNT');
  }
  return n;
}
