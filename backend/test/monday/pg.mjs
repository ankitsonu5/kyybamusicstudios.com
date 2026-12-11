// Test helper: every test gets a fresh schema in the test database, dropped afterwards.
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { BookingStore } from '../../src/monday/store.mjs';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://localhost:5432/kyyba_test';
export const newSchema = () => `t_${randomBytes(8).toString('hex')}`;

export async function dropSchema(schema) {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await pool.end(); }
}

/** A store on its own pool + schema; cleaned up when the test ends. */
export async function storeFor(t, schema = newSchema()) {
  const store = await BookingStore.open({ connectionString: TEST_DATABASE_URL, schema });
  t.after(async () => { await store.close(); await dropSchema(schema); });
  return store;
}
