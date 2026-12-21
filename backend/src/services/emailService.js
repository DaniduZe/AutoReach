import nodemailer from 'nodemailer';
import fs from 'fs';
import path from 'path';

export function makeTransport() {
  const port = Number(process.env.EMAIL_PORT || 587);
  const secure =
    process.env.EMAIL_SECURE !== undefined ? process.env.EMAIL_SECURE === 'true' : port === 465;

  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port,
    secure,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 240000,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
}

export async function sendEmail({
  to,
  cc,
  bcc,
  subject,
  text,
  flyerPath,
  fromName,
  requireFlyer = false
}) {
  if (requireFlyer && (!flyerPath || !fs.existsSync(flyerPath))) {
    throw new Error(`Flyer not found at path: ${flyerPath || '(empty)'}`);
  }

  let attachments = [];
  if (flyerPath) {
    if (!fs.existsSync(flyerPath)) {
      throw new Error(`Flyer not found at path: ${flyerPath}`);
    }
    attachments = [
      {
        filename: path.basename(flyerPath),
        path: flyerPath
      }
    ];
  }

  const senderName =
    String(fromName || process.env.FROM_NAME || 'Birthday Bot')
      .replace(/[\r\n<>"]+/g, ' ')
      .trim() || 'Birthday Bot';
  const senderEmail = process.env.FROM_EMAIL || process.env.EMAIL_USER;
  const safeSubject =
    String(subject || 'AutoReach Notification')
      .replace(/[\r\n]+/g, ' ')
      .trim() || 'AutoReach Notification';

  const transporter = makeTransport();
  try {
    await transporter.sendMail({
      from: { name: senderName, address: senderEmail },
      to,
      cc: Array.isArray(cc) && cc.length > 0 ? cc : cc || undefined,
      bcc: Array.isArray(bcc) && bcc.length > 0 ? bcc : bcc || undefined,
      subject: safeSubject,
      text: text || '',
      attachments
    });
  } finally {
    transporter.close();
  }
}

export async function sendBirthdayEmail(opts) {
  return sendEmail({ ...opts, requireFlyer: true });
}
