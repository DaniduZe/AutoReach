import multer from 'multer';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const flyersDir = path.join(__dirname, '..', '..', 'flyers');

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function detectImageMimeFromMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: '.png' };
  }

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }

  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }

  return null;
}

export function removeUploadedFile(file) {
  if (!file?.path) return;
  try {
    fs.unlinkSync(file.path);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('Could not clean up uploaded file:', err?.message || err);
    }
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!fs.existsSync(flyersDir)) fs.mkdirSync(flyersDir, { recursive: true });
    cb(null, flyersDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? ext : '.png';
    const base =
      path
        .basename(file.originalname || 'flyer', ext)
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'flyer';
    cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${safeExt}`);
  }
});

export const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      return cb(new Error('Only PNG, JPEG, or WebP images are allowed.'));
    }
    cb(null, true);
  },
  limits: { fileSize: 15 * 1024 * 1024 }
});

export function verifyUploadedFlyer(req, res, next) {
  if (!req.file) return next();
  try {
    const fd = fs.openSync(req.file.path, 'r');
    const head = Buffer.alloc(12);
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, head, 0, 12, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (bytesRead < 12 || !detectImageMimeFromMagicBytes(head)) {
      removeUploadedFile(req.file);
      req.file = undefined;
      return res.status(400).json({ message: 'Only valid PNG, JPEG, or WebP images are allowed.' });
    }
    return next();
  } catch (err) {
    removeUploadedFile(req.file);
    req.file = undefined;
    return next(err);
  }
}
