import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config';

/** AES-256-GCM for secrets and stored credentials. Key = SHA-256(TF_SECRET_KEY). */
const key = createHash('sha256').update(config.secretKey).digest();

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decrypt(payload: string | undefined): string {
  if (!payload) return '';
  const [v, iv, tag, data] = payload.split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** "sk_test_abcd1234" → "sk_test_••••••••••••1234" (keeps a recognisable prefix and the last 4 chars). */
export function mask(value: string): string {
  if (!value) return '';
  const prefix = value.match(/^[a-z]+_(test_|live_)?/i)?.[0] ?? '';
  return prefix + '••••••••••••' + value.slice(-4);
}
