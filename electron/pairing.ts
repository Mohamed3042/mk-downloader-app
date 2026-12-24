import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const FILE = 'pairing.json';
const HEX = /^[0-9a-f]{64}$/;

function readKey(file: string): Buffer | null {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.v === 1 && typeof saved.key === 'string' && HEX.test(saved.key)) return Buffer.from(saved.key, 'hex');
  } catch { /* Missing or unreadable: make a new one. */ }
  return null;
}

/** The 32 key bytes shared with the extension. Creates `pairing.json` (tmp + rename) when missing or invalid; null when the folder cannot be written. */
export function ensurePairingKey(dir: string): Buffer | null {
  try {
    const file = path.join(dir, FILE);
    const existing = readKey(file);
    if (existing) return existing;
    const key = randomBytes(32);
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({v: 1, key: key.toString('hex')}));
      fs.renameSync(temp, file);
    } catch (error) { try { fs.unlinkSync(temp); } catch { /* Nothing to clean. */ } throw error; }
    return key;
  } catch { return null; }
}

const mac = (key: Buffer, message: string | Buffer) => createHmac('sha256', key).update(message).digest('hex');

/** The reply to a hello nonce: hex(HMAC-SHA256(key, "mk-hello\n" + nonce)). */
export const helloProof = (key: Buffer, nonce: string) => mac(key, `mk-hello\n${nonce}`);

/** The signature of a request: hex(HMAC-SHA256(key, path + "\n" + rawBody)). */
export const requestMac = (key: Buffer, requestPath: string, rawBody: Buffer | string) =>
  mac(key, Buffer.concat([Buffer.from(`${requestPath}\n`, 'utf8'), Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8')]));

/** Constant-time check of a presented signature against the expected one. */
export function verifyRequest(key: Buffer, requestPath: string, rawBody: Buffer, presented: unknown): boolean {
  if (typeof presented !== 'string' || !HEX.test(presented)) return false;
  return timingSafeEqual(Buffer.from(presented, 'hex'), Buffer.from(requestMac(key, requestPath, rawBody), 'hex'));
}
