import { affectedRows, parameters, type AsyncSqlAdapter, type SqlCommand, type SqlResult, type SqlRow, type SqlValue } from './contract.js';

// Structural interface keeps Node-only imports out of the portable contract.
export interface LocalSqliteConnection {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: SqlValue[]): unknown[];
    run(...params: SqlValue[]): { changes: number | bigint };
  };
}
export function createSqliteAdapter(getConnection: () => LocalSqliteConnection): AsyncSqlAdapter {
  function executeOn(db: LocalSqliteConnection, command: SqlCommand): SqlResult {
    const params = parameters(command);
    const stmt = db.prepare(command.sql);
    return command.mode === 'rows'
      ? { rows: stmt.all(...params) as SqlRow[], changes: null }
      : { rows: [], changes: affectedRows(stmt.run(...params).changes) };
  }
  return {
    async execute(command) { return executeOn(getConnection(), command); },
    async batch(commands) {
      if (!commands.length) return [];
      const db = getConnection();
      // No await or external network call while the local transaction is open.
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = commands.map(command => executeOn(db, command));
        db.exec('COMMIT');
        return results;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* retain original failure */ }
        throw error;
      }
    },
  };
}
