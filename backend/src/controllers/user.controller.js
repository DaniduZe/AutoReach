import { pool } from '../config/pgdb.js';
import { removeUploadedFile } from '../middleware/upload.js';
import { getBirthdaySendCheck, sendBirthdayForUser } from '../services/birthdayJob.js';

function parsePositiveIntId(raw) {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function isValidIsoDate(dob) {
  const str = String(dob ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
  );
}

function formatUser(row) {
  return {
    id: row.id,
    _id: row.id,
    serialNo: row.serial_no,
    name: row.name,
    fullName: row.full_name,
    email: row.email,
    dob: row.dob,
    flyerUrl: row.flyer_url,
    pictureUrl: row.flyer_url,
    createdAt: row.created_at
  };
}

export async function listUsers(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM users ORDER BY COALESCE(serial_no, 999999) ASC, id ASC'
    );
    res.json(rows.map(formatUser));
  } catch (e) {
    next(e);
  }
}

export async function getUser(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid member ID.' });
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ message: 'Not found' });
    res.json(formatUser(rows[0]));
  } catch (e) {
    next(e);
  }
}

export async function createUser(req, res, next) {
  try {
    const { name, fullName, email, dob, serialNo } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanDob = typeof dob === 'string' ? dob.trim() : '';

    if (!cleanName || cleanName.length > 200) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Valid display name is required.' });
    }
    if (!isValidEmail(cleanEmail) || cleanEmail.length > 150) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Valid email address is required.' });
    }
    if (!isValidIsoDate(cleanDob)) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Valid date of birth (YYYY-MM-DD) is required.' });
    }

    let parsedSerial = null;
    if (serialNo !== undefined && serialNo !== null && String(serialNo).trim() !== '') {
      parsedSerial = parsePositiveIntId(serialNo);
      if (!parsedSerial) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'serialNo must be a positive integer.' });
      }
    }

    const flyerUrl = req.file ? `/flyers/${req.file.filename}` : '';
    const { rows } = await pool.query(
      `INSERT INTO users (serial_no, name, full_name, email, dob, flyer_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        parsedSerial,
        cleanName,
        typeof fullName === 'string' ? fullName.trim().slice(0, 255) : '',
        cleanEmail,
        cleanDob,
        flyerUrl
      ]
    );
    res.status(201).json(formatUser(rows[0]));
  } catch (e) {
    removeUploadedFile(req.file);
    if (e.code === '23505') {
      return res.status(409).json({ message: 'Email already exists.' });
    }
    next(e);
  }
}

export async function updateUser(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      removeUploadedFile(req.file);
      return res.status(400).json({ message: 'Invalid member ID.' });
    }

    const existing = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      removeUploadedFile(req.file);
      return res.status(404).json({ message: 'Not found' });
    }

    const current = existing.rows[0];
    const { name, fullName, email, dob, serialNo } = req.body || {};

    let nextName = current.name;
    if (name !== undefined) {
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName || cleanName.length > 200) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'Valid display name is required.' });
      }
      nextName = cleanName;
    }

    let nextEmail = current.email;
    if (email !== undefined) {
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!isValidEmail(cleanEmail) || cleanEmail.length > 150) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'Valid email address is required.' });
      }
      nextEmail = cleanEmail;
    }

    let nextDob = current.dob;
    if (dob !== undefined) {
      const cleanDob = typeof dob === 'string' ? dob.trim() : '';
      if (!isValidIsoDate(cleanDob)) {
        removeUploadedFile(req.file);
        return res.status(400).json({ message: 'Valid date of birth (YYYY-MM-DD) is required.' });
      }
      nextDob = cleanDob;
    }

    let nextSerial = current.serial_no;
    if (serialNo !== undefined) {
      const trimmedSerial = serialNo === null ? '' : String(serialNo).trim();
      if (trimmedSerial === '') {
        nextSerial = null;
      } else {
        const parsed = parsePositiveIntId(trimmedSerial);
        if (!parsed) {
          removeUploadedFile(req.file);
          return res.status(400).json({ message: 'serialNo must be a positive integer.' });
        }
        nextSerial = parsed;
      }
    }

    const nextFullName =
      fullName !== undefined
        ? typeof fullName === 'string'
          ? fullName.trim().slice(0, 255)
          : ''
        : current.full_name;
    const flyerUrl = req.file ? `/flyers/${req.file.filename}` : current.flyer_url;

    const { rows } = await pool.query(
      `UPDATE users
       SET serial_no = $1,
           name = $2,
           full_name = $3,
           email = $4,
           dob = $5,
           flyer_url = $6
       WHERE id = $7
       RETURNING *`,
      [nextSerial, nextName, nextFullName, nextEmail, nextDob, flyerUrl, id]
    );
    res.json(formatUser(rows[0]));
  } catch (e) {
    removeUploadedFile(req.file);
    if (e.code === '23505') {
      return res.status(409).json({ message: 'Email already exists.' });
    }
    next(e);
  }
}

export async function removeUser(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid member ID.' });
    const { rowCount } = await pool.query('DELETE FROM users WHERE id = $1', [id]);
    if (rowCount === 0) return res.status(404).json({ message: 'Not found' });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
}

export async function checkBirthdayManualSend(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid member ID.' });
    const check = await getBirthdaySendCheck(id);
    if (!check) return res.status(404).json({ message: 'Not found' });
    const { user, ...summary } = check;
    res.json(summary);
  } catch (e) {
    next(e);
  }
}

export async function manualSendBirthdayEmail(req, res, next) {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid member ID.' });
    const check = await getBirthdaySendCheck(id);
    if (!check) return res.status(404).json({ message: 'Not found' });

    if (!check.hasFlyer) {
      return res.status(400).json({
        message: `No birthday flyer file found for ${check.name}. Upload a flyer first.`
      });
    }

    const force = Boolean(req.body?.force);
    if (check.warnings.length > 0 && !force) {
      const { user, ...summary } = check;
      return res.status(409).json({
        message: 'Confirmation required before manual sending.',
        ...summary
      });
    }

    const { rows: allUsers } = await pool.query('SELECT * FROM users');
    const result = await sendBirthdayForUser(check.user, allUsers);
    res.json({ ok: true, ...result });
  } catch (e) {
    next(e);
  }
}
