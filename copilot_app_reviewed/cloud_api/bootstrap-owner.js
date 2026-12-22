import 'dotenv/config';
import pg from 'pg';
import argon2 from 'argon2';
const { DATABASE_URL, BOOTSTRAP_EMAIL, BOOTSTRAP_PASSWORD, BOOTSTRAP_NAME } = process.env;
if (!DATABASE_URL || !BOOTSTRAP_EMAIL || !BOOTSTRAP_PASSWORD || BOOTSTRAP_PASSWORD.length < 14) {
  throw Error('DATABASE_URL, BOOTSTRAP_EMAIL and strong BOOTSTRAP_PASSWORD (>=14 chars) required');
}
const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const passwordHash = await argon2.hash(BOOTSTRAP_PASSWORD, { type: argon2.argon2id });
  const result = await client.query(
    'INSERT INTO users(email,password_hash,full_name,platform_admin) VALUES(lower($1),$2,$3,true) ON CONFLICT DO NOTHING RETURNING id',
    [BOOTSTRAP_EMAIL, passwordHash, BOOTSTRAP_NAME || 'Platform Owner']
  );
  console.log(result.rowCount ? 'Owner created. Delete bootstrap secrets now.' : 'Email already exists; no changes made.');
} finally {
  await client.end();
}