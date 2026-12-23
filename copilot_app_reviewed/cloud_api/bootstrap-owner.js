import 'dotenv/config';
import pg from 'pg';
import argon2 from 'argon2';

// This one-time operation must use the dedicated Neon owner connection.
// The hosted API must continue using DATABASE_URL with the restricted runtime role.
const {
  BOOTSTRAP_DATABASE_URL,
  DATABASE_URL,
  BOOTSTRAP_EMAIL,
  BOOTSTRAP_PASSWORD,
  BOOTSTRAP_NAME,
} = process.env;

const EXPECTED_DATABASE = 'copilot_app';
const EXPECTED_ROLE = 'copilot_app_owner';

if (!BOOTSTRAP_DATABASE_URL || !BOOTSTRAP_EMAIL || !BOOTSTRAP_PASSWORD ||
    BOOTSTRAP_PASSWORD.length < 14) {
  throw new Error(
    'BOOTSTRAP_DATABASE_URL, BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD (>=14 chars) are required'
  );
}
if (DATABASE_URL && BOOTSTRAP_DATABASE_URL === DATABASE_URL) {
  throw new Error('Bootstrap connection must be separate from the runtime DATABASE_URL');
}

const email = BOOTSTRAP_EMAIL.trim().toLowerCase();
if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254) {
  throw new Error('BOOTSTRAP_EMAIL is invalid');
}

const client = new pg.Client({
  connectionString: BOOTSTRAP_DATABASE_URL,
  connectionTimeoutMillis: 5000,
  application_name: 'copilot-app-one-time-owner-bootstrap',
});

let inTransaction = false;
try {
  await client.connect();

  const target = await client.query(
    'SELECT current_database() AS database_name, current_user AS role_name'
  );
  const actual = target.rows[0];
  if (actual.database_name !== EXPECTED_DATABASE ||
      actual.role_name !== EXPECTED_ROLE) {
    throw new Error('Database target/role mismatch; no account changes made');
  }

  await client.query('BEGIN');
  inTransaction = true;
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('copilot-app-platform-owner-bootstrap'))"
  );

  const existing = await client.query(
    'SELECT id, password_hash, platform_admin, disabled FROM users WHERE lower(email)=lower($1) FOR UPDATE',
    [email]
  );

  if (existing.rowCount) {
    const user = existing.rows[0];
    if (user.disabled || !user.platform_admin ||
        !(await argon2.verify(user.password_hash, BOOTSTRAP_PASSWORD))) {
      throw new Error(
        'An account already uses this email but is not a matching active platform owner; no changes made'
      );
    }
    await client.query('COMMIT');
    inTransaction = false;
    process.stdout.write('Platform owner already verified; no changes made.\\n');
  } else {
    const passwordHash = await argon2.hash(BOOTSTRAP_PASSWORD, {
      type: argon2.argon2id,
    });
    const inserted = await client.query(
      'INSERT INTO users(email,password_hash,full_name,platform_admin) VALUES($1,$2,$3,true) RETURNING id',
      [email, passwordHash, (BOOTSTRAP_NAME || 'Platform Owner').trim().slice(0, 160)]
    );
    if (inserted.rowCount !== 1) {
      throw new Error('Platform owner creation was not confirmed');
    }
    await client.query('COMMIT');
    inTransaction = false;
    process.stdout.write('Platform owner created successfully. Remove bootstrap secrets immediately.\\n');
  }
} catch (error) {
  if (inTransaction) await client.query('ROLLBACK').catch(() => {});
  process.stderr.write(`Bootstrap failed: ${error.message}\\n`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
