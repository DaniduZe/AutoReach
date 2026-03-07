import { pool } from '../config/pgdb.js';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
dotenv.config();

async function init() {
    try {
        await pool.query(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(100) UNIQUE NOT NULL,
        email VARCHAR(150) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) DEFAULT 'user',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
        console.log('✅ auth_users table ready');

        // Seed default admin if not exists
        const existing = await pool.query(
            "SELECT id FROM auth_users WHERE username = 'admin'"
        );
        if (existing.rows.length === 0) {
            const hash = await bcrypt.hash('admin123', 10);
            await pool.query(
                "INSERT INTO auth_users (username, email, password_hash, role) VALUES ('admin', 'admin@birthday.com', $1, 'admin')",
                [hash]
            );
            console.log('✅ Default admin created  →  username: admin  |  password: admin123');
        } else {
            console.log('ℹ️  Admin user already exists, skipping seed.');
        }

        await pool.end();
    } catch (err) {
        console.error('❌ Init error:', err.message);
        process.exit(1);
    }
}

init();
