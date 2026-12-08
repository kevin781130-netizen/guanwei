import { affectedRows, parameters, type AsyncSqlAdapter, type SqlCommand, type SqlResult, type SqlRow, type SqlValue } from './contract.js';

// Minimal structural subset of the Workers D1 binding; no Node or Wrangler import.
interface D1Response {
  success: boolean;
  results?: unknown[];
  meta: { changes?: number };
}
export interface D1Statement {
  bind(...values: SqlValue[]): D1Statement;
  all(): Promise<D1Response>;
  run(): Promise<D1Response>;
}
export interface D1Binding {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Response[]>;
}
export function createD1Adapter(binding: D1Binding): AsyncSqlAdapter {
  function prepare(command: SqlCommand): D1Statement {
    const values = parameters(command);
    const stmt = binding.prepare(command.sql);
    return values.length ? stmt.bind(...values) : stmt;
  }
  function normalize(command: SqlCommand, result: D1Response): SqlResult {
    if (!result.success) throw new Error('D1_STATEMENT_FAILED');
    return command.mode === 'rows'
      ? { rows: (result.results ?? []) as SqlRow[], changes: null }
      : { rows: [], changes: affectedRows(result.meta.changes) };
  }
  return {
    async execute(command) {
      const stmt = prepare(command);
      return normalize(command, await (command.mode === 'rows' ? stmt.all() : stmt.run()));
    },
    async batch(commands) {
      if (!commands.length) return [];
      // D1 owns the transaction. Do not send BEGIN/COMMIT or emulate with a loop.
      const results = await binding.batch(commands.map(prepare));
      if (results.length !== commands.length) throw new Error('D1_BATCH_RESULT_MISMATCH');
      return results.map((result, i) => normalize(commands[i], result));
    },
  };
}
