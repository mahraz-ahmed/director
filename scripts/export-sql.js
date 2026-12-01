// Turns the old data.json into SQL for D1: node scripts/export-sql.js > import.sql
// The items go in as 'legacy' data, which the owner (OWNER_EMAIL, else the first ALLOWED_EMAILS entry) claims when
// they next sign in. (To load them into an account that already exists, replace 'legacy' with that account's user id.)
import fs from 'node:fs';

const { items } = JSON.parse(fs.readFileSync(process.argv[2] || 'data.json', 'utf8'));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
for (const item of items) {
  console.log(
    `INSERT INTO items (user_id, id, data, created_at) VALUES ('legacy', ${q(item.id)}, ${q(JSON.stringify(item))}, ${q(item.createdAt)}) ` +
      'ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data;',
  );
}
