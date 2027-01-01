const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** @param {Uint8Array} bytes @returns {Promise<Uint8Array>} */
async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('zip: DecompressionStream unsupported in this browser');
  const stream = new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (bytes)])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * @param {Uint8Array} bytes
 * @param {(name: string) => boolean} [want]
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function readZip(bytes, want = () => true) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocd = -1;
  const floor = Math.max(0, bytes.length - (22 + 0xffff));
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === EOCD_SIG && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: end-of-central-directory record not found');
  const total = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('zip: zip64 archives unsupported');
  }

  const cdEnd = cdOffset + cdSize;
  if (cdEnd > eocd) throw new Error(`zip: truncated central directory at byte ${cdOffset}`);
  const decoder = new TextDecoder();
  /** @type {Map<string, Uint8Array>} */
  const out = new Map();
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cdEnd || view.getUint32(p, true) !== CENTRAL_SIG) {
      throw new Error(`zip: bad central-directory signature at byte ${p}`);
    }
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const uncompSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localAt = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (p > cdEnd) throw new Error(`zip: truncated central-directory entry ${i}`);
    if (name.endsWith('/') || !want(name)) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localAt === 0xffffffff) {
      throw new Error(`zip: zip64 entry unsupported (${name})`);
    }
    if (out.has(name)) throw new Error(`zip: duplicate entry ${name}`);
    if (localAt + 30 > cdOffset || view.getUint32(localAt, true) !== LOCAL_SIG) {
      throw new Error(`zip: bad local header for ${name} at byte ${localAt}`);
    }
    const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    if (dataAt + compSize > cdOffset) throw new Error(`zip: truncated entry ${name}`);
    if (method !== 0 && method !== 8) throw new Error(`zip: unsupported compression method ${method} for ${name}`);
    const comp = bytes.subarray(dataAt, dataAt + compSize);
    const raw = method === 0 ? comp.slice() : await inflate(comp);
    if (raw.length !== uncompSize) throw new Error(`zip: size mismatch for ${name} (${raw.length} != ${uncompSize})`);
    out.set(name, raw);
  }
  return out;
}
