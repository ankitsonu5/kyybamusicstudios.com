// npm run import:payload — copy Payload CMS data (schema "cms") into schema "content".
// Safe to run again: rows that already exist are skipped. Schema "cms" is left untouched.
import { pool } from "../db.ts";
import { migrateContent } from "../cms/schema.ts";
import { importPayload, payloadSchemaExists } from "../cms/import-payload.ts";
import { config } from "../config.ts";

try {
  await migrateContent();
  if (!(await payloadSchemaExists())) {
    console.error(
      `No Payload data found (schema "${config.payloadSchema}" has no posts table).`,
    );
    process.exitCode = 1;
  } else {
    const result = await importPayload();
    console.log(
      `Imported from "${config.payloadSchema}" into "${config.contentSchema}" (new rows):`,
    );
    for (const [k, v] of Object.entries(result))
      console.log(`  ${k.padEnd(15)} ${v}`);
  }
} catch (e) {
  console.error("Import failed:", (e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
