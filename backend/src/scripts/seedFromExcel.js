import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { pool } from '../config/pgdb.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Extract ZIP entries using the Central Directory so data-descriptor entries work reliably.
 */
function readZipEntries(buffer) {
  // Find End of Central Directory signature (0x06054b50)
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid XLSX/ZIP file: EOCD not found');

  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  const entries = {};

  let pos = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header');
    }
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const fileName = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);

    // Jump to local file header to find data start
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compData = buffer.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries[fileName] = compData;
    } else if (method === 8) {
      entries[fileName] = zlib.inflateRawSync(compData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${fileName}`);
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSharedStrings(xmlText) {
  const strings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRegex.exec(xmlText)) !== null) {
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch;
    let combined = '';
    while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    strings.push(combined);
  }
  return strings;
}

function parseSheetRows(xmlText, sharedStrings) {
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(xmlText)) !== null) {
    const rowObj = {};
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      if (!refMatch) continue;
      const col = refMatch[1];
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        value = tMatch ? decodeXmlEntities(tMatch[1]) : '';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vMatch) {
          value = vMatch[1];
          if (cellType === 's') {
            value = sharedStrings[Number(value)] ?? '';
          }
        }
      }
      rowObj[col] = value.trim();
    }
    rows.push(rowObj);
  }
  return rows;
}

function excelSerialToIsoDate(serial) {
  const num = Number(serial);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid Excel serial date: ${serial}`);
  }
  const ms = Date.UTC(1899, 11, 30) + Math.round(num) * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function toTitleCase(str) {
  return str
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

async function seed() {
  const backendRoot = path.resolve(__dirname, '..', '..');
  const excelPath = path.resolve(backendRoot, '..', 'Data.xlsx');
  const flyersDir = path.join(backendRoot, 'flyers');

  if (!fs.existsSync(excelPath)) {
    throw new Error(`Data.xlsx not found at ${excelPath}`);
  }
  if (!fs.existsSync(flyersDir)) {
    throw new Error(`Flyers directory not found at ${flyersDir}`);
  }

  const xlsxBuf = fs.readFileSync(excelPath);
  const entries = readZipEntries(xlsxBuf);
  const sharedStrings = entries['xl/sharedStrings.xml']
    ? parseSharedStrings(entries['xl/sharedStrings.xml'].toString('utf8'))
    : [];
  const sheetBuf = entries['xl/worksheets/sheet1.xml'];
  if (!sheetBuf) {
    throw new Error('xl/worksheets/sheet1.xml not found in Data.xlsx');
  }

  const allRows = parseSheetRows(sheetBuf.toString('utf8'), sharedStrings);
  const dataRows = allRows.slice(1).filter((r) => r.A);

  const flyerFiles = fs.readdirSync(flyersDir);
  let count = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const serialNo = i + 1;
    const row = dataRows[i];
    const email = (row.A || '').trim().toLowerCase();
    const fullName = (row.B || '').trim();
    const fname = row.C || '';
    const lname = row.D || '';
    const displayName = toTitleCase(`${fname} ${lname}`);
    const dob = excelSerialToIsoDate(row.E);

    const prefix = `${String(serialNo).padStart(2, '0')}_`;
    const matchedFlyer = flyerFiles.find(
      (f) => f.startsWith(prefix) && f.toLowerCase().endsWith('.png')
    );
    if (!matchedFlyer) {
      throw new Error(`Missing flyer file starting with ${prefix} in ${flyersDir}`);
    }
    const flyerFullPath = path.join(flyersDir, matchedFlyer);
    if (!fs.existsSync(flyerFullPath)) {
      throw new Error(`Flyer does not exist on disk: ${flyerFullPath}`);
    }
    const flyerUrl = `/flyers/${matchedFlyer}`;

    await pool.query(
      `INSERT INTO users (serial_no, name, full_name, email, dob, flyer_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (email) DO UPDATE SET
         serial_no = EXCLUDED.serial_no,
         name = EXCLUDED.name,
         full_name = EXCLUDED.full_name,
         dob = EXCLUDED.dob,
         flyer_url = EXCLUDED.flyer_url`,
      [serialNo, displayName, fullName, email, dob, flyerUrl]
    );
    count++;
  }

  console.log(`✅ Seeded ${count} users from Data.xlsx into PostgreSQL users table.`);
  await pool.end();
}

seed().catch(async (err) => {
  console.error('❌ Seed error:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
