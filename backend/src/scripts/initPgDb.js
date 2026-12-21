import { pool } from '../config/pgdb.js';
import bcrypt from 'bcryptjs';
import { DEFAULT_SETTINGS } from '../services/settingsService.js';

async function init() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(100) UNIQUE NOT NULL,
        email VARCHAR(150) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) DEFAULT 'user',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    console.log('✅ auth_users table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        serial_no INTEGER,
        name VARCHAR(200) NOT NULL,
        full_name VARCHAR(255) DEFAULT '',
        email VARCHAR(150) UNIQUE NOT NULL,
        dob DATE NOT NULL,
        flyer_url TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    console.log('✅ users table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS special_events (
        id SERIAL PRIMARY KEY,
        title VARCHAR(200) NOT NULL,
        subject VARCHAR(255) NOT NULL,
        event_date DATE NOT NULL,
        event_time VARCHAR(5) NOT NULL DEFAULT '00:00',
        email_body TEXT NOT NULL,
        flyer_url TEXT DEFAULT '',
        recipient_mode VARCHAR(20) NOT NULL DEFAULT 'all',
        recipient_emails TEXT[] NOT NULL DEFAULT '{}',
        status VARCHAR(20) NOT NULL DEFAULT 'scheduled',
        last_sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    console.log('✅ special_events table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        birthday_subject TEXT NOT NULL,
        birthday_body TEXT NOT NULL,
        use_bold_italic_name BOOLEAN NOT NULL DEFAULT TRUE,
        copy_mode VARCHAR(10) NOT NULL DEFAULT 'cc',
        from_name VARCHAR(150) NOT NULL DEFAULT 'Birthday Bot',
        birthday_send_time VARCHAR(5) NOT NULL DEFAULT '00:00',
        birthday_cron_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await pool.query(
      `INSERT INTO settings (
         id, birthday_subject, birthday_body, use_bold_italic_name,
         copy_mode, from_name, birthday_send_time, birthday_cron_enabled
       ) VALUES (1, $1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [
        DEFAULT_SETTINGS.birthdaySubject,
        DEFAULT_SETTINGS.birthdayBody,
        DEFAULT_SETTINGS.useBoldItalicName,
        DEFAULT_SETTINGS.copyMode,
        DEFAULT_SETTINGS.fromName,
        DEFAULT_SETTINGS.birthdaySendTime,
        DEFAULT_SETTINGS.birthdayCronEnabled
      ]
    );
    console.log('✅ settings table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS email_logs (
        id SERIAL PRIMARY KEY,
        kind VARCHAR(30) NOT NULL,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        event_id INTEGER REFERENCES special_events(id) ON DELETE SET NULL,
        recipient_to TEXT NOT NULL,
        recipient_cc TEXT DEFAULT '',
        subject TEXT NOT NULL,
        status VARCHAR(20) NOT NULL,
        error_message TEXT DEFAULT '',
        sent_date DATE NOT NULL,
        sent_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    console.log('✅ email_logs table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        ip_address VARCHAR(64) DEFAULT '',
        user_agent TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)'
    );
    console.log('✅ user_sessions table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS mcp_audit_logs (
        id SERIAL PRIMARY KEY,
        tool_name VARCHAR(100) NOT NULL,
        args_summary TEXT DEFAULT '',
        status VARCHAR(20) NOT NULL,
        error_message TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    console.log('✅ mcp_audit_logs table ready');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
        id SERIAL PRIMARY KEY,
        access_token_hash CHAR(64) UNIQUE NOT NULL,
        refresh_token_hash CHAR(64) UNIQUE,
        client_id VARCHAR(200) NOT NULL,
        user_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        scope TEXT DEFAULT '',
        resource TEXT DEFAULT '',
        access_expires_at TIMESTAMPTZ NOT NULL,
        refresh_expires_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_user_id ON mcp_oauth_tokens(user_id)'
    );
    console.log('✅ mcp_oauth_tokens table ready');

    // Idempotent migration for existing TIMESTAMP columns -> TIMESTAMPTZ
    await pool.query(`
      DO $$
      DECLARE
        col RECORD;
      BEGIN
        FOR col IN
          SELECT table_name, column_name
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND data_type = 'timestamp without time zone'
            AND table_name IN (
              'auth_users', 'users', 'special_events',
              'settings', 'email_logs', 'user_sessions', 'mcp_audit_logs'
            )
        LOOP
          EXECUTE format(
            'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE CURRENT_SETTING(''TIMEZONE'')',
            col.table_name, col.column_name, col.column_name
          );
        END LOOP;
      END $$;
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_email_logs_lookup ON email_logs(kind, user_id, event_id, sent_date, status)'
    );
    console.log('✅ TIMESTAMPTZ columns and email_logs index verified');

    const adminUsername = (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
    const adminEmail = (process.env.ADMIN_EMAIL || 'admin@autoreach.local').trim().toLowerCase();
    const existingAdmin = await pool.query(
      'SELECT 1 FROM auth_users WHERE username = $1 LIMIT 1',
      [adminUsername]
    );

    if (existingAdmin.rowCount > 0) {
      console.log(`✅ Preserved existing "${adminUsername}" account and password hash`);
    } else {
      let adminPassword = process.env.ADMIN_PASSWORD || '';
      if (process.env.NODE_ENV === 'production') {
        if (adminPassword.length < 12) {
          console.error(
            '❌ ADMIN_PASSWORD must be set (at least 12 characters) when NODE_ENV=production and no admin account exists yet.'
          );
          await pool.end();
          process.exit(1);
        }
      } else if (!adminPassword) {
        adminPassword = 'admin';
        console.warn(
          '⚠️  ADMIN_PASSWORD not set in .env; seeding default initial password for missing admin only (non-production).'
        );
      }

      const hash = await bcrypt.hash(adminPassword, 12);
      await pool.query(
        `INSERT INTO auth_users (username, email, password_hash, role)
         VALUES ($1, $2, $3, 'admin')
         ON CONFLICT (username) DO NOTHING`,
        [adminUsername, adminEmail, hash]
      );
      console.log(`✅ Created initial admin account → username: ${adminUsername}`);
    }

    await pool.end();
  } catch (err) {
    console.error('❌ Init error:', err.message);
    process.exit(1);
  }
}

init();
