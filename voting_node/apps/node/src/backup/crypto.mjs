// NOT FOR PROFIT — civic public good, not a commercial product.
// Passphrase encryption for node backups: scrypt → AES-256-GCM, in authenticated chunks so
// a large archive streams without being held in memory.
//
// File layout:
//   "ZKVBAK01" · u32 header length · header JSON · records…
//   record = u8 flags (1 = last) · u32 ciphertext length · ciphertext · 16-byte GCM tag
// Record i uses nonce = noncePrefix(8) ‖ u32(i) and authenticates
// sha256(magic ‖ length ‖ header) ‖ u32(i) ‖ flags, so records cannot be reordered, moved
// between files or dropped, and a file cut short is refused (no record flagged last).

import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { Transform } from 'node:stream';

export const MAGIC = Buffer.from('ZKVBAK01', 'ascii');
export const FORMAT = 'zk-voting-backup';
/** OWASP's scrypt baseline (128 MiB). Tests may pass a smaller N. */
export const DEFAULT_KDF = Object.freeze({ N: 2 ** 17, r: 8, p: 1 });
export const CHUNK_SIZE = 64 * 1024;
export const MIN_PASSPHRASE = 12;
const MAX_HEADER = 4096;
const LIMITS = { maxN: 2 ** 20, maxR: 16, maxP: 4 };

export class BackupCryptoError extends Error {
  constructor(message, code = 'BACKUP_CRYPTO') {
    super(message);
    this.code = code;
  }
}

export function checkPassphrase(passphrase) {
  const p = typeof passphrase === 'string' ? passphrase : '';
  if (p.length < MIN_PASSPHRASE) throw new BackupCryptoError(`the passphrase must be at least ${MIN_PASSPHRASE} characters`, 'WEAK_PASSPHRASE');
  if (p.length > 1024) throw new BackupCryptoError('the passphrase is too long', 'WEAK_PASSPHRASE');
  return p;
}

export function deriveKey(passphrase, salt, { N, r, p }) {
  return new Promise((resolve, reject) => {
    scrypt(Buffer.from(String(passphrase).normalize('NFC'), 'utf8'), salt, 32, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};

function recordAad(headerHash, index, flags) {
  return Buffer.concat([headerHash, u32(index), Buffer.of(flags)]);
}

function headerHashOf(prefix, header) {
  return createHash('sha256').update(prefix).update(header).digest();
}

/** A Transform that encrypts what is written to it. */
export function createEncryptStream(passphrase, { kdf = DEFAULT_KDF, chunkSize = CHUNK_SIZE } = {}) {
  checkPassphrase(passphrase);
  const salt = randomBytes(16);
  const noncePrefix = randomBytes(8);
  const header = Buffer.from(
    JSON.stringify({
      format: FORMAT,
      version: 1,
      cipher: 'aes-256-gcm',
      kdf: { name: 'scrypt', N: kdf.N, r: kdf.r, p: kdf.p, salt: salt.toString('base64') },
      noncePrefix: noncePrefix.toString('base64'),
      chunkSize,
    }),
    'utf8',
  );
  const prefix = Buffer.concat([MAGIC, u32(header.length)]);
  const headerHash = headerHashOf(prefix, header);
  let key;
  let index = 0;
  let pending = [];
  let pendingBytes = 0;

  const seal = (plain, last) => {
    const flags = last ? 1 : 0;
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.concat([noncePrefix, u32(index)]));
    cipher.setAAD(recordAad(headerHash, index, flags));
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    index += 1;
    return Buffer.concat([Buffer.of(flags), u32(ct.length), ct, cipher.getAuthTag()]);
  };

  return new Transform({
    construct(callback) {
      deriveKey(passphrase, salt, kdf).then(
        (k) => {
          key = k;
          this.push(Buffer.concat([prefix, header]));
          callback();
        },
        (err) => callback(err),
      );
    },
    transform(chunk, _enc, callback) {
      pending.push(chunk);
      pendingBytes += chunk.length;
      // Keep at least one byte back, so the last record is never empty unless the input is.
      while (pendingBytes > chunkSize) {
        const all = Buffer.concat(pending);
        this.push(seal(all.subarray(0, chunkSize), false));
        pending = [all.subarray(chunkSize)];
        pendingBytes = pending[0].length;
      }
      callback();
    },
    flush(callback) {
      this.push(seal(Buffer.concat(pending), true));
      key = null;
      callback();
    },
  });
}

/** A Transform that decrypts and authenticates a backup file. */
export function createDecryptStream(passphrase, { limits = LIMITS } = {}) {
  let buf = Buffer.alloc(0);
  let headerHash = null;
  let header = null;
  let key = null;
  let index = 0;
  let done = false;

  async function parseHeader() {
    if (buf.length < MAGIC.length + 4) return false;
    if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupCryptoError('not a zk-voting backup file', 'NOT_A_BACKUP');
    const len = buf.readUInt32BE(MAGIC.length);
    if (len > MAX_HEADER) throw new BackupCryptoError('backup header is too large', 'BAD_HEADER');
    if (buf.length < MAGIC.length + 4 + len) return false;
    const prefix = buf.subarray(0, MAGIC.length + 4);
    const raw = buf.subarray(MAGIC.length + 4, MAGIC.length + 4 + len);
    try {
      header = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new BackupCryptoError('backup header is not valid', 'BAD_HEADER');
    }
    const k = header?.kdf || {};
    const pow2 = (n) => Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;
    if (
      header.format !== FORMAT ||
      header.version !== 1 ||
      header.cipher !== 'aes-256-gcm' ||
      k.name !== 'scrypt' ||
      !pow2(k.N) ||
      k.N > limits.maxN ||
      !Number.isInteger(k.r) ||
      k.r < 1 ||
      k.r > limits.maxR ||
      !Number.isInteger(k.p) ||
      k.p < 1 ||
      k.p > limits.maxP ||
      !Number.isInteger(header.chunkSize) ||
      header.chunkSize < 1 ||
      header.chunkSize > 16 * 1024 * 1024
    ) {
      throw new BackupCryptoError('unsupported backup format or parameters', 'BAD_HEADER');
    }
    header.salt = Buffer.from(k.salt || '', 'base64');
    header.noncePrefixBytes = Buffer.from(header.noncePrefix || '', 'base64');
    if (header.salt.length < 16 || header.noncePrefixBytes.length !== 8) throw new BackupCryptoError('backup header is not valid', 'BAD_HEADER');
    headerHash = headerHashOf(prefix, raw);
    key = await deriveKey(passphrase, header.salt, k);
    buf = buf.subarray(MAGIC.length + 4 + len);
    return true;
  }

  function nextRecord() {
    if (buf.length < 5) return null;
    const flags = buf[0];
    const len = buf.readUInt32BE(1);
    if (flags > 1 || len > header.chunkSize) throw new BackupCryptoError('the backup file is damaged', 'DAMAGED');
    if (buf.length < 5 + len + 16) return null;
    const ct = buf.subarray(5, 5 + len);
    const tag = buf.subarray(5 + len, 5 + len + 16);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.concat([header.noncePrefixBytes, u32(index)]));
    decipher.setAAD(recordAad(headerHash, index, flags));
    decipher.setAuthTag(tag);
    let plain;
    try {
      plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
      throw new BackupCryptoError(
        index === 0 ? 'wrong passphrase, or the backup file is damaged' : 'the backup file is damaged',
        index === 0 ? 'BAD_PASSPHRASE' : 'DAMAGED',
      );
    }
    index += 1;
    buf = buf.subarray(5 + len + 16);
    if (flags === 1) done = true;
    return plain;
  }

  return new Transform({
    transform(chunk, _enc, callback) {
      (async () => {
        if (done) throw new BackupCryptoError('unexpected data after the end of the backup', 'DAMAGED');
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (!header && !(await parseHeader())) return;
        for (let plain = nextRecord(); plain; plain = done ? null : nextRecord()) {
          if (plain.length) this.push(plain);
          if (done) break;
        }
        if (done && buf.length) throw new BackupCryptoError('unexpected data after the end of the backup', 'DAMAGED');
      })().then(() => callback(), callback);
    },
    flush(callback) {
      key = null;
      if (!done) callback(new BackupCryptoError('the backup file is incomplete (cut short)', 'TRUNCATED'));
      else callback();
    },
  });
}
