// npm run create-admin -- you@example.com [--name "Your Name"]
// Creates an admin account with a random one-time password, printed once.
// (Admins are created only here or by a signed-in admin — there is no public sign-up.)
import { pool } from "../db.ts";
import { C, migrateContent } from "../cms/schema.ts";
import { audit } from "../cms/auth.ts";
import { hashPassword, randomPassword } from "../cms/password.ts";

const args = process.argv.slice(2);
const nameAt = args.indexOf("--name");
const name = nameAt >= 0 ? (args[nameAt + 1] ?? "").trim() : "";
const positional = args.filter(
  (a, i) => !a.startsWith("--") && !(nameAt >= 0 && i === nameAt + 1),
);
const email = positional[0]?.trim().toLowerCase();

try {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error(
      'Usage: npm run create-admin -- you@example.com [--name "Your Name"]',
    );
    process.exitCode = 1;
  } else {
    await migrateContent();
    const exists = await pool.query(
      `SELECT 1 FROM ${C}.users WHERE email = $1`,
      [email],
    );
    if (exists.rowCount) {
      console.error(
        `A user with the email ${email} already exists. Use "Forgot password" on the sign-in page instead.`,
      );
      process.exitCode = 1;
    } else {
      const password = randomPassword();
      const { rows } = await pool.query(
        `INSERT INTO ${C}.users (email, name, role, password_hash) VALUES ($1, $2, 'admin', $3) RETURNING id`,
        [email, name || email.split("@")[0], await hashPassword(password)],
      );
      await audit(
        pool,
        null,
        "user.create",
        "user",
        rows[0].id,
        `${email} (admin, via create-admin)`,
      );
      console.log(`Admin created: ${email}`);
      console.log(`One-time password: ${password}`);
      console.log(
        "Sign in at /admin/ and change it (Account → Change password). It is not shown again.",
      );
    }
  }
} catch (e) {
  console.error("create-admin failed:", (e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
