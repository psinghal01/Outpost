import crypto from 'crypto';

const DEFAULT_ID_LEN = 6;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function generate(length: number = DEFAULT_ID_LEN): string {
  const bytes = crypto.randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) {
    const byte = bytes[i] ?? 0;
    id += ALPHABET[byte % ALPHABET.length] ?? '';
  }
  return id;
}
