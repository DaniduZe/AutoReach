import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './config/pgdb.js';
import userRoutes from './routes/user.routes.js';
import authRoutes from './routes/auth.routes.js';
import eventRoutes from './routes/event.routes.js';
import settingsRoutes from './routes/settings.routes.js';
import { verifyToken } from './middleware/auth.js';
import { startBirthdayJob } from './services/birthdayJob.js';
import { startSpecialEventJob } from './services/specialEventJob.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('❌ JWT_SECRET must be set (at least 32 characters) in .env');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set(
  'trust proxy',
  process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || true : false
);

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

const allowedOrigin = process.env.FRONTEND_URL || 'http://localhost:5173';
app.use(
  cors({
    origin: allowedOrigin,
    credentials: true
  })
);

// Reject cross-site browser mutations via Origin / Referer check
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin) {
    if (origin !== allowedOrigin) {
      return res.status(403).json({ message: 'Cross-site request blocked.' });
    }
    return next();
  }
  if (referer) {
    try {
      if (new URL(referer).origin !== allowedOrigin) {
        return res.status(403).json({ message: 'Cross-site request blocked.' });
      }
    } catch {
      return res.status(403).json({ message: 'Cross-site request blocked.' });
    }
  }
  return next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Authenticated static flyers directory (cookies are sent on same-site <img> requests)
app.use('/flyers', verifyToken, express.static(path.join(__dirname, '..', 'flyers')));

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/settings', settingsRoutes);

// Safe global error handler (never expose stack traces or SQL internals)
app.use((err, req, res, next) => {
  if (err?.name === 'MulterError' || err?.message?.includes('images are allowed')) {
    return res.status(400).json({ message: err.message });
  }
  if (err?.statusCode >= 400 && err?.statusCode < 500) {
    return res.status(err.statusCode).json({ message: err.message });
  }
  console.error('Unhandled server error:', err?.message || err);
  res.status(500).json({ message: 'Internal server error.' });
});

const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');

pool
  .query('SELECT 1')
  .then(async () => {
    console.log('✅ PostgreSQL connected');
    app.listen(PORT, HOST, () => console.log(`🚀 Server running on http://${HOST}:${PORT}`));
    await startBirthdayJob();
    startSpecialEventJob();
  })
  .catch((err) => {
    console.error('❌ PostgreSQL connection error:', err.message);
    process.exit(1);
  });
