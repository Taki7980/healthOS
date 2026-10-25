import fs from 'node:fs'; import process from 'node:process';
console.log('Apply db/001_init.sql with your PostgreSQL client (DATABASE_URL is intentionally not required for mock development).');
if(!fs.existsSync('db/001_init.sql')) process.exit(1);
