import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RAW_FLYERS_DIR = path.resolve(__dirname, '..', '..', 'backend', 'flyers');
if (!fs.existsSync(RAW_FLYERS_DIR)) {
  fs.mkdirSync(RAW_FLYERS_DIR, { recursive: true });
}
export const FLYERS_DIR = fs.realpathSync(RAW_FLYERS_DIR);

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export function detectImageMimeFromMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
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

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }

  return null;
}

export function resolveSafeFlyerPath(
  filename,
  { mustExist = true, verifyImage = false } = {}
) {
  if (typeof filename !== 'string' || !filename.trim()) {
    throw new Error('Flyer filename is required.');
  }
  const clean = filename.trim();
  if (clean.includes('\0') || clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
    throw new Error('Invalid flyer filename: path traversal or separators are forbidden.');
  }

  const candidate = path.resolve(FLYERS_DIR, clean);
  if (path.dirname(candidate) !== FLYERS_DIR || !candidate.startsWith(FLYERS_DIR + path.sep)) {
    throw new Error('Access denied: resolved path escapes flyers directory.');
  }

  if (mustExist) {
    if (!fs.existsSync(candidate)) {
      throw new Error(`Flyer not found: ${clean}`);
    }
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(FLYERS_DIR + path.sep)) {
      throw new Error('Access denied: symlink escapes flyers directory.');
    }
    if (!fs.statSync(real).isFile()) {
      throw new Error(`Flyer is not a regular file: ${clean}`);
    }
    if (verifyImage) {
      const fd = fs.openSync(real, 'r');
      const head = Buffer.alloc(12);
      let bytesRead = 0;
      try {
        bytesRead = fs.readSync(fd, head, 0, 12, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (bytesRead < 12 || !detectImageMimeFromMagicBytes(head)) {
        throw new Error(`File "${clean}" is not a valid PNG, JPEG, or WebP image.`);
      }
    }
    return real;
  }

  if (fs.realpathSync(path.dirname(candidate)) !== FLYERS_DIR) {
    throw new Error('Access denied: parent directory escapes flyers root.');
  }
  return candidate;
}

export function listAllFlyers() {
  const names = fs.readdirSync(FLYERS_DIR).sort((a, b) => a.localeCompare(b));
  const result = [];
  for (const name of names) {
    try {
      const fullPath = resolveSafeFlyerPath(name, { mustExist: true });
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      result.push({
        filename: name,
        flyerUrl: `/flyers/${name}`,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString()
      });
    } catch {
      // Skip non-regular or invalid entries
    }
  }
  return result;
}

export async function loadFlyerForGemini(filename, maxWidth = 800) {
  const fullPath = resolveSafeFlyerPath(filename, { mustExist: true });
  const rawBuffer = fs.readFileSync(fullPath);
  const detected = detectImageMimeFromMagicBytes(rawBuffer);
  if (!detected) {
    throw new Error(`File "${filename}" is not a valid PNG, JPEG, or WebP image.`);
  }

  const safeWidth = Math.min(Math.max(Number(maxWidth) || 800, 200), 1200);
  const { data, info } = await sharp(rawBuffer)
    .rotate()
    .resize({ width: safeWidth, withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer({ resolveWithObject: true });

  return {
    filename,
    flyerUrl: `/flyers/${filename}`,
    originalMimeType: detected.mimeType,
    originalBytes: rawBuffer.length,
    previewMimeType: 'image/jpeg',
    previewBytes: data.length,
    width: info.width,
    height: info.height,
    base64: data.toString('base64')
  };
}

export async function saveUploadedFlyer({ imageBase64, originalName = 'flyer' }) {
  if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
    throw new Error('imageBase64 is required.');
  }

  const stripped = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  const maxBase64Chars = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 16;
  if (stripped.length > maxBase64Chars) {
    throw new Error('Flyer exceeds 15 MB limit.');
  }

  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0) {
    throw new Error('Invalid base64 image payload.');
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new Error('Flyer exceeds 15 MB limit.');
  }

  const detected = detectImageMimeFromMagicBytes(buf);
  if (!detected) {
    throw new Error('Only PNG, JPEG, or WebP images are allowed (magic-byte check failed).');
  }

  let meta;
  try {
    meta = await sharp(buf).metadata();
  } catch {
    throw new Error('Uploaded file is not a decodable PNG, JPEG, or WebP image.');
  }
  if (!meta?.width || !meta?.height) {
    throw new Error('Uploaded image has invalid dimensions.');
  }

  const rawBase = path.basename(String(originalName || 'flyer'), path.extname(String(originalName || '')));
  const safeBase = rawBase.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'flyer';
  const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeBase}${detected.ext}`;
  const destPath = resolveSafeFlyerPath(filename, { mustExist: false });

  fs.writeFileSync(destPath, buf);
  return {
    filename,
    flyerUrl: `/flyers/${filename}`,
    bytes: buf.length,
    mimeType: detected.mimeType
  };
}
