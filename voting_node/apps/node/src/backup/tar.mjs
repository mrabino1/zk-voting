// NOT FOR PROFIT — civic public good, not a commercial product.
// Minimal POSIX tar (ustar + pax path records) for backup archives: regular files only.
// A decrypted backup is an ordinary .tar.gz that `tar -xzf` can open.

const BLOCK = 512;

function octal(value, width) {
  const s = Math.floor(Number(value)).toString(8);
  if (s.length > width - 1) throw new Error('tar field overflow');
  return `${s.padStart(width - 1, '0')}\0`;
}

function header({ name, size, mode = 0o600, mtime = Date.now() / 1000, type = '0' }) {
  const b = Buffer.alloc(BLOCK);
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) throw new Error('tar name too long for a plain header');
  nameBytes.copy(b, 0);
  b.write(octal(mode & 0o7777, 8), 100, 'ascii');
  b.write(octal(0, 8), 108, 'ascii');
  b.write(octal(0, 8), 116, 'ascii');
  b.write(octal(size, 12), 124, 'ascii');
  b.write(octal(mtime, 12), 136, 'ascii');
  b.write('        ', 148, 'ascii');
  b.write(type, 156, 'ascii');
  b.write('ustar\0', 257, 'ascii');
  b.write('00', 263, 'ascii');
  let sum = 0;
  for (const x of b) sum += x;
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return b;
}

const padding = (size) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return Buffer.from(`${len}${body}`, 'utf8');
}

/**
 * Tar stream of `entries`: `{ name, size, mode?, mtime?, body }` where body is a Buffer or
 * a function returning an async iterable of Buffers that yields exactly `size` bytes.
 */
export async function* tarStream(entries) {
  for await (const entry of entries) {
    const name = String(entry.name);
    if (Buffer.byteLength(name) > 100) {
      const pax = paxRecord('path', name);
      yield header({ name: `PaxHeaders/${name.slice(-80).replace(/[^\w.-]/g, '_')}`, size: pax.length, type: 'x' });
      yield pax;
      yield padding(pax.length);
    }
    const shortName = Buffer.byteLength(name) > 100 ? name.slice(-100).replace(/^[^/]*\//, '') : name;
    yield header({ name: shortName, size: entry.size, mode: entry.mode, mtime: entry.mtime });
    let written = 0;
    if (Buffer.isBuffer(entry.body)) {
      written = entry.body.length;
      yield entry.body;
    } else {
      for await (const chunk of entry.body()) {
        written += chunk.length;
        if (written > entry.size) throw new Error(`${name} grew while it was being backed up`);
        yield chunk;
      }
    }
    if (written !== entry.size) throw new Error(`${name} changed size while it was being backed up`);
    yield padding(entry.size);
  }
  yield Buffer.alloc(BLOCK * 2);
}

function parseOctal(b) {
  const s = b.toString('ascii').replace(/\0.*$/s, '').trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(buf) {
  const out = {};
  let o = 0;
  while (o < buf.length) {
    const sp = buf.indexOf(0x20, o);
    if (sp < 0) break;
    const len = Number(buf.subarray(o, sp).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0) break;
    const rec = buf.subarray(sp + 1, o + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    o += len;
  }
  return out;
}

/**
 * Read a tar stream. `onEntry({ name, size, mode, type })` returns null to skip the entry,
 * or `{ write(buf): Promise|void, end(): Promise|void }` to receive its bytes.
 */
export async function readTar(source, onEntry) {
  let buf = Buffer.alloc(0);
  let state = { kind: 'header' };
  let paxPath = null;
  let ended = false;

  const step = async () => {
    for (;;) {
      if (state.kind === 'header') {
        if (buf.length < BLOCK) return;
        const h = buf.subarray(0, BLOCK);
        buf = buf.subarray(BLOCK);
        if (h.every((x) => x === 0)) {
          ended = true;
          return;
        }
        let sum = 0;
        for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : h[i];
        if (sum !== parseOctal(h.subarray(148, 156))) throw new Error('tar header checksum mismatch');
        const type = String.fromCharCode(h[156] || 0x30);
        const size = parseOctal(h.subarray(124, 136));
        const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
        let name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
        if (prefix) name = `${prefix}/${name}`;
        if (paxPath && type !== 'x') {
          name = paxPath;
          paxPath = null;
        }
        const mode = parseOctal(h.subarray(100, 108));
        if (type === 'x') {
          state = { kind: 'pax', size, chunks: [], left: size, pad: (BLOCK - (size % BLOCK)) % BLOCK };
        } else {
          const sink = type === '0' ? await onEntry({ name, size, mode, type }) : null;
          state = { kind: 'body', sink, left: size, pad: (BLOCK - (size % BLOCK)) % BLOCK };
        }
        continue;
      }
      if (state.left > 0) {
        if (!buf.length) return;
        const take = buf.subarray(0, Math.min(buf.length, state.left));
        buf = buf.subarray(take.length);
        state.left -= take.length;
        if (state.kind === 'pax') state.chunks.push(Buffer.from(take));
        else if (state.sink) await state.sink.write(Buffer.from(take));
        continue;
      }
      if (buf.length < state.pad) return;
      buf = buf.subarray(state.pad);
      if (state.kind === 'pax') paxPath = parsePax(Buffer.concat(state.chunks)).path || null;
      else if (state.sink) await state.sink.end();
      state = { kind: 'header' };
    }
  };

  for await (const chunk of source) {
    if (ended) continue;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    await step();
  }
  if (!ended) throw new Error('the archive ends early');
}
