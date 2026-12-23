/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * The door to the client in Rust (`prover/client/src/lib.rs`), which does all arithmetic with
 * votes, keys and proofs. Works in browsers, workers and Node.
 */

const utf8 = new TextEncoder();
const none = new Uint8Array(0);

/** @param {BufferSource | Response | Promise<Response>} source the built `client.wasm` */
export async function openClient(source) {
  let memory;
  const imports = {
    device: {
      random(at, length) {
        // At most 65,536 bytes a call, as the Web Crypto API has it.
        for (let i = 0; i < length; i += 65_536) {
          crypto.getRandomValues(new Uint8Array(memory.buffer, at + i, Math.min(65_536, length - i)));
        }
      },
    },
  };
  const given = await source;
  const { instance } =
    typeof Response !== 'undefined' && given instanceof Response
      ? await WebAssembly.instantiateStreaming(given, imports)
      : await WebAssembly.instantiate(given, imports);
  const wasm = instance.exports;
  memory = wasm.memory;

  /** Copies bytes in; the function that is called with the place frees it. */
  const put = (bytes) => {
    const at = wasm.room(Math.ceil(bytes.byteLength / 8));
    new Uint8Array(memory.buffer, at, bytes.byteLength).set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    return at;
  };
  const taken = (length) => new Uint8Array(memory.buffer, wasm.out(), length).slice();

  return {
    /** Runs one of the client's functions. */
    call(name, input = {}, data = none) {
      const [n, i] = [utf8.encode(name), utf8.encode(JSON.stringify(input))];
      let length;
      try {
        length = wasm.call(put(n), n.length, put(i), i.length, put(data), data.byteLength);
      } catch (err) {
        // It stopped itself. Why is where a result would be.
        const text = new TextDecoder().decode(new Uint8Array(memory.buffer, wasm.out(), 2048)).split('\0')[0];
        throw new Error(/^\{"error"/.test(text) ? JSON.parse(text).error : err.message);
      }
      const answer = JSON.parse(new TextDecoder().decode(taken(length)));
      if (answer.error != null) throw new Error(answer.error);
      return answer.ok;
    },
    /** Part `i` of the rows to hash. */
    rows: (i) => taken(wasm.rows(i)),
    /** Hashes such a part, `width` numbers a row. */
    hash: (rows, width) => taken(wasm.hash(put(rows), rows.byteLength / 8, width)),
  };
}
