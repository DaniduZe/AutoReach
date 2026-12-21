import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

const { Pool, types } = pg;

// Keep PostgreSQL DATE (OID 1082) as 'YYYY-MM-DD' string to prevent UTC timezone shifts
types.setTypeParser(1082, (val) => val);

if (process.env.PG_PASSWORD === undefined || process.env.PG_PASSWORD === '') {
  throw new Error('PG_PASSWORD must be set in backend/.env');
}

export const pool = new Pool({
  host: process.env.PG_HOST || 'localhost',
  port: parseInt(process.env.PG_PORT || '5432', 10),
  user: process.env.PG_USER || 'postgres',
  password: process.env.PG_PASSWORD,
  database: process.env.PG_DATABASE || 'BD',
});

pool.on('error', (err) => {
  console.error('❌ PostgreSQL pool error:', err.message);
});
