import { Router } from "express";
import { spawn } from "child_process";
import { Readable, Transform, Writable, PassThrough } from "stream";
import { pipeline, finished } from "stream/promises";
import path from "path";
import fs from "fs/promises";
import { createReadStream, createWriteStream } from "fs";
import os from "os";
import crypto from "crypto";
import zlib from "zlib";
import { once } from "events";


// ======================================================================
// ENGINE — ZIP / TAR readers and writers on Node built-ins only
// (no archiver, no yauzl, no multer: nothing to install, nothing to keep in sync)
// ======================================================================
const ZIP64_ENTRY_LIMIT = 0xf0000000; // entries this big (or bigger) are written with ZIP64 records
const U32 = 0xffffffff;

const zerr = (code, message, status) => Object.assign(new Error(message), { code, status });
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};

// ---------- CRC-32 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32js(buf, prev = 0) {
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// native when available (Node >= 20.15 / 22.2), JS fallback otherwise
const crc32 = typeof zlib.crc32 === "function" ? (b, p = 0) => zlib.crc32(b, p) : crc32js;

// ---------- DOS date/time ----------
function toDos(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  let y = d.getFullYear();
  if (y < 1980) return { date: (1 << 5) | 1, time: 0 };
  if (y > 2107) y = 2107;
  return {
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}
function fromDos(date, time) {
  const t = new Date(
    ((date >> 9) & 0x7f) + 1980,
    Math.max(((date >> 5) & 0xf) - 1, 0),
    date & 0x1f || 1,
    (time >> 11) & 0x1f,
    (time >> 5) & 0x3f,
    (time & 0x1f) * 2
  ).getTime();
  return Number.isFinite(t) ? t : 0;
}

// ---------- names ----------
const CP437 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
function decodeName(buf, utf8Flag) {
  if (utf8Flag) return buf.toString("utf8");
  let ascii = true;
  for (let i = 0; i < buf.length; i++) if (buf[i] > 127) { ascii = false; break; }
  if (ascii) return buf.toString("latin1");
  try {
    return strictUtf8.decode(buf); // most tools write UTF-8 even without setting the flag
  } catch {
    let s = "";
    for (const b of buf) s += b < 128 ? String.fromCharCode(b) : CP437[b - 128];
    return s;
  }
}

// Path coming from an archive or from the browser -> a safe, relative, forward-slash path. Never throws.
function normalizeEntryPath(raw) {
  let s = String(raw ?? "").replace(/\\/g, "/").replace(/[\u0000-\u001f]/g, "");
  s = s.replace(/^[A-Za-z]:(?![^/])/, "").replace(/^[A-Za-z]:/, "");
  const dir = s.endsWith("/");
  const parts = [];
  for (const seg of s.split("/")) {
    if (!seg || seg === ".") continue;
    parts.push(seg === ".." ? "_" : seg.length > 255 ? seg.slice(0, 255) : seg); // neutralise ".." instead of following it
  }
  return { path: parts.join("/"), dir };
}

function dedupePaths(entries) {
  const seen = new Map();
  for (const e of entries) {
    const key = e.path.toLowerCase() + (e.dir ? "/" : "");
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    if (n === 0) continue;
    const slash = e.path.lastIndexOf("/");
    const dirPart = slash >= 0 ? e.path.slice(0, slash + 1) : "";
    const base = slash >= 0 ? e.path.slice(slash + 1) : e.path;
    const dot = e.dir ? -1 : base.lastIndexOf(".");
    e.path = dot > 0 ? `${dirPart}${base.slice(0, dot)} (${n + 1})${base.slice(dot)}` : `${dirPart}${base} (${n + 1})`;
  }
  return entries;
}

// ---------- ZipCrypto (traditional ZIP password protection) ----------
class ZipCrypto {
  constructor(password) {
    this.k0 = 305419896;
    this.k1 = 591751049;
    this.k2 = 878082192;
    for (const b of Buffer.from(String(password), "utf8")) this.update(b);
  }
  update(b) {
    this.k0 = (CRC_TABLE[(this.k0 ^ b) & 0xff] ^ (this.k0 >>> 8)) >>> 0;
    this.k1 = (this.k1 + (this.k0 & 0xff)) >>> 0;
    this.k1 = (Math.imul(this.k1, 134775813) + 1) >>> 0;
    this.k2 = (CRC_TABLE[(this.k2 ^ (this.k1 >>> 24)) & 0xff] ^ (this.k2 >>> 8)) >>> 0;
  }
  keyByte() {
    const t = (this.k2 | 2) & 0xffff;
    return (Math.imul(t, t ^ 1) >>> 8) & 0xff;
  }
  decrypt(buf) {
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i] ^ this.keyByte();
      this.update(c);
      buf[i] = c;
    }
  }
  encrypt(buf) {
    for (let i = 0; i < buf.length; i++) {
      const p = buf[i];
      buf[i] = p ^ this.keyByte();
      this.update(p);
    }
  }
}

class ZipCryptoEncrypt extends Transform {
  constructor(password, checkByte) {
    super();
    this.c = new ZipCrypto(password);
    const head = crypto.randomBytes(12);
    head[11] = checkByte;
    this.c.encrypt(head);
    this.push(head);
  }
  _transform(chunk, _enc, cb) {
    const b = Buffer.from(chunk);
    this.c.encrypt(b);
    cb(null, b);
  }
}

class ZipCryptoDecrypt extends Transform {
  constructor(password, checkBytes) {
    super();
    this.c = new ZipCrypto(password);
    this.checks = checkBytes;
    this.head = 0;
  }
  _transform(chunk, _enc, cb) {
    const b = Buffer.from(chunk);
    let off = 0;
    while (this.head < 12 && off < b.length) {
      const p = b[off] ^ this.c.keyByte();
      this.c.update(p);
      this.head++;
      off++;
      if (this.head === 12 && !this.checks.includes(p)) return cb(zerr("WRONG_PASSWORD", "Wrong password"));
    }
    if (off < b.length) {
      const body = b.subarray(off);
      this.c.decrypt(body);
      this.push(body);
    }
    cb();
  }
}

// ---------- ZIP reader ----------
async function readZipDirectory(filePath, { maxEntries = 100000 } = {}) {
  const fh = await fs.open(filePath, "r");
  try {
    const { size } = await fh.stat();
    if (size < 22) throw zerr("NOT_ZIP", "This is not a ZIP archive.");
    const tailLen = Math.min(size, 22 + 0xffff + 20);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);

    let pos = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) <= tailLen) {
        pos = i;
        break;
      }
    }
    if (pos < 0) throw zerr("NOT_ZIP", "ZIP index not found. The file is damaged or is not a ZIP archive.");

    const eocdAbs = size - tailLen + pos;
    let cdSize = tail.readUInt32LE(pos + 12);
    let cdOffset = tail.readUInt32LE(pos + 16);
    const comment = tail.subarray(pos + 22, pos + 22 + tail.readUInt16LE(pos + 20)).toString("utf8");
    let base = eocdAbs;

    if (tail.readUInt16LE(pos + 10) === 0xffff || cdSize === U32 || cdOffset === U32) {
      const loc = pos - 20;
      if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
        const rec = Buffer.alloc(56);
        let found = false;
        for (const cand of [Number(tail.readBigUInt64LE(loc + 8)), eocdAbs - 76]) {
          if (cand < 0) continue;
          await fh.read(rec, 0, 56, cand);
          if (rec.readUInt32LE(0) === 0x06064b50) {
            found = true;
            base = cand;
            break;
          }
        }
        if (!found) throw zerr("BAD_ZIP", "The ZIP64 index is damaged.");
        cdSize = Number(rec.readBigUInt64LE(40));
        cdOffset = Number(rec.readBigUInt64LE(48));
      }
    }
    if (cdSize > 512 * 1024 * 1024) throw zerr("BAD_ZIP", "The ZIP index is unreasonably large.");
    const prefix = Math.max(0, base - cdSize - cdOffset); // bytes in front of the archive (self-extractors)
    const cd = Buffer.alloc(cdSize);
    if (cdSize) await fh.read(cd, 0, cdSize, prefix + cdOffset);

    const entries = [];
    let p = 0;
    while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
      if (entries.length >= maxEntries)
        throw zerr("TOO_MANY", `Too many files in this archive (limit ${maxEntries.toLocaleString("en-US")}).`);
      const madeBy = cd.readUInt16LE(p + 4);
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const dosTime = cd.readUInt16LE(p + 12);
      const dosDate = cd.readUInt16LE(p + 14);
      const crc = cd.readUInt32LE(p + 16);
      let packed = cd.readUInt32LE(p + 20);
      let usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const attr = cd.readUInt32LE(p + 38);
      let lho = cd.readUInt32LE(p + 42);
      const end = p + 46 + nameLen + extraLen + commentLen;
      if (end > cd.length) throw zerr("BAD_ZIP", "The ZIP index is damaged.");
      const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
      const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);

      let name = null;
      let aesVersion = 0;
      for (let x = 0; x + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(x);
        const len = extra.readUInt16LE(x + 2);
        const body = extra.subarray(x + 4, x + 4 + len);
        if (id === 0x0001) {
          let o = 0;
          if (usize === U32 && o + 8 <= body.length) { usize = Number(body.readBigUInt64LE(o)); o += 8; }
          if (packed === U32 && o + 8 <= body.length) { packed = Number(body.readBigUInt64LE(o)); o += 8; }
          if (lho === U32 && o + 8 <= body.length) { lho = Number(body.readBigUInt64LE(o)); o += 8; }
        } else if (id === 0x7075 && len > 5 && body[0] === 1 && body.readUInt32LE(1) === crc32(nameBuf)) {
          name = body.subarray(5).toString("utf8"); // Info-ZIP unicode path
        } else if (id === 0x9901 && len >= 7) {
          aesVersion = body.readUInt16LE(0);
        }
        x += 4 + len;
      }
      if (name === null) name = decodeName(nameBuf, (flags & 0x800) !== 0);
      p = end;

      const host = madeBy >> 8;
      const unixMode = host === 3 ? attr >>> 16 : 0;
      const isLink = (unixMode & 0xf000) === 0xa000;
      const norm = normalizeEntryPath(name);
      if (!norm.path) continue;
      entries.push({
        path: norm.path,
        dir: norm.dir || (attr & 0x10) !== 0 || (unixMode & 0xf000) === 0x4000,
        link: isLink,
        size: usize,
        packed,
        crc,
        method,
        flags,
        enc: (flags & 1) !== 0,
        aes: method === 99 || aesVersion > 0,
        mtime: fromDos(dosDate, dosTime),
        dosTime,
        lho: lho + prefix,
        mode: unixMode & 0o7777,
      });
    }
    return { entries, comment, size, prefix };
  } finally {
    await fh.close();
  }
}

async function zipDataStart(filePath, e) {
  if (e._ds !== undefined) return e._ds;
  const fh = await fs.open(filePath, "r");
  try {
    const h = Buffer.alloc(30);
    const { bytesRead } = await fh.read(h, 0, 30, e.lho);
    if (bytesRead < 30 || h.readUInt32LE(0) !== 0x04034b50) throw zerr("BAD_ZIP", `The entry "${e.path}" is damaged.`);
    e._ds = e.lho + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    return e._ds;
  } finally {
    await fh.close();
  }
}

class EntryVerifier extends Transform {
  constructor(e) {
    super();
    this.e = e;
    this.n = 0;
    this.crc = 0;
  }
  _transform(chunk, _enc, cb) {
    this.n += chunk.length;
    if (this.n > this.e.size) return cb(zerr(this.e.enc ? "WRONG_PASSWORD" : "SIZE_MISMATCH", `"${this.e.path}" is larger than its header says (damaged or hostile archive).`));
    this.crc = crc32(chunk, this.crc);
    cb(null, chunk);
  }
  _flush(cb) {
    if (this.n !== this.e.size) return cb(zerr(this.e.enc ? "WRONG_PASSWORD" : "SIZE_MISMATCH", `"${this.e.path}" is shorter than expected.`));
    if (this.crc !== this.e.crc) return cb(zerr(this.e.enc ? "WRONG_PASSWORD" : "CRC_MISMATCH", this.e.enc ? "Wrong password" : `"${this.e.path}" failed its CRC-32 check (the file is damaged).`));
    cb();
  }
}

function checkBytesFor(e) {
  return [(e.dosTime >> 8) & 0xff, (e.crc >>> 24) & 0xff];
}

async function zipEntryHeaderOk(filePath, e, password) {
  const ds = await zipDataStart(filePath, e);
  const fh = await fs.open(filePath, "r");
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, ds);
    if (bytesRead < 12) return false;
    const c = new ZipCrypto(password);
    c.decrypt(head);
    return checkBytesFor(e).includes(head[11]);
  } finally {
    await fh.close();
  }
}

// Readable of the (decrypted, inflated, CRC-checked) content of one entry
async function openZipEntry(filePath, e, { password } = {}) {
  if (e.dir) return Readable.from([]);
  if (e.aes) throw zerr("UNSUPPORTED_METHOD", "This entry uses AES encryption, which needs 7-Zip on the server.", 422);
  if (e.method !== 0 && e.method !== 8) throw zerr("UNSUPPORTED_METHOD", `Unsupported compression method (${e.method}).`, 422);
  if (e.enc && !password) throw zerr("PASSWORD_REQUIRED", "This file is password-protected.", 401);
  if (e.size === 0 && !e.enc) return Readable.from([]);
  const start = await zipDataStart(filePath, e);
  const src = createReadStream(filePath, { start, end: start + e.packed - 1, highWaterMark: 256 * 1024 });
  const chain = [src];
  if (e.enc) chain.push(new ZipCryptoDecrypt(password, checkBytesFor(e)));
  if (e.method === 8) chain.push(zlib.createInflateRaw());
  chain.push(new EntryVerifier(e));
  const out = new PassThrough();
  pipeline(...chain, out).catch((err) => {
    if (e.enc && err.code && err.code.startsWith("Z_")) err = zerr("WRONG_PASSWORD", "Wrong password");
    out.destroy(err);
  });
  return out;
}

// ---------- ZIP writer ----------
class ZipWriter {
  constructor(dest, { comment = "" } = {}) {
    this.dest = dest;
    this.offset = 0;
    this.cd = [];
    this.meta = [];
    this.comment = Buffer.from(comment, "utf8");
  }

  // pipeline() ends its last stream, so every entry needs its own sink in front of the shared destination
  makeSink() {
    return new Writable({
      highWaterMark: 64 * 1024,
      write: (chunk, _e, cb) => this.raw(chunk).then(() => cb(), cb),
    });
  }

  raw(buf) {
    this.offset += buf.length;
    if (this.dest.write(buf)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (fn, arg) => {
        this.dest.off("drain", onDrain);
        this.dest.off("error", onErr);
        this.dest.off("close", onClose);
        fn(arg);
      };
      const onDrain = () => done(resolve);
      const onErr = (err) => done(reject, err);
      const onClose = () => done(reject, new Error("The destination was closed before the archive was finished."));
      this.dest.once("drain", onDrain);
      this.dest.once("error", onErr);
      this.dest.once("close", onClose);
    });
  }

  // source: Readable (files) — null for folders
  async addEntry({ name, source = null, size = 0, mtime = Date.now(), mode, store = false, dir = false, password = null, level = 6, signal, onBytes }) {
    const nm = dir && !name.endsWith("/") ? `${name}/` : name;
    const nameBuf = Buffer.from(nm, "utf8");
    if (nameBuf.length > 0xffff) throw zerr("NAME_TOO_LONG", "A file name is too long for the ZIP format.");
    const dos = toDos(mtime);
    const localOffset = this.offset;

    if (dir) {
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(10, 4);
      lh.writeUInt16LE(0x0800, 6);
      lh.writeUInt16LE(dos.time, 10);
      lh.writeUInt16LE(dos.date, 12);
      lh.writeUInt16LE(nameBuf.length, 26);
      await this.raw(Buffer.concat([lh, nameBuf]));
      this.cd.push(this.centralRecord({ nameBuf, flags: 0x0800, method: 0, dos, crc: 0, csize: 0, usize: 0, localOffset, z64: false, extAttr: (((0o40000 | (mode ?? 0o755)) << 16) | 0x10) >>> 0 }));
      this.meta.push({ path: nm.replace(/\/$/, ""), dir: true, size: 0, packed: 0, mtime });
      return { size: 0, packed: 0 };
    }

    const enc = !!password;
    const method = store || size === 0 ? 0 : 8;
    const z64 = size >= ZIP64_ENTRY_LIMIT;
    const flags = 0x0808 | (enc ? 1 : 0);
    const extra = z64 ? Buffer.concat([u16(1), u16(16), Buffer.alloc(16)]) : Buffer.alloc(0);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(z64 ? 45 : method === 8 || enc ? 20 : 10, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dos.time, 10);
    lh.writeUInt16LE(dos.date, 12);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(extra.length, 28);
    await this.raw(Buffer.concat([lh, nameBuf, extra]));

    let crc = 0;
    let usize = 0;
    let csize = 0;
    const meter = new Transform({
      transform: (chunk, _e, cb) => {
        usize += chunk.length;
        crc = crc32(chunk, crc);
        onBytes?.(chunk.length);
        cb(null, chunk);
      },
    });
    const counter = new Transform({
      transform: (chunk, _e, cb) => {
        csize += chunk.length;
        cb(null, chunk);
      },
    });
    const chain = [source, meter];
    if (method === 8) chain.push(zlib.createDeflateRaw({ level, memLevel: 8, chunkSize: 64 * 1024 }));
    if (enc) chain.push(new ZipCryptoEncrypt(password, (dos.time >> 8) & 0xff));
    chain.push(counter, this.makeSink());
    await pipeline(...chain, { signal });
    if (usize !== size) throw zerr("CHANGED", `"${nm}" changed while it was being archived.`);

    const dd = z64 ? Buffer.alloc(24) : Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    if (z64) {
      dd.writeBigUInt64LE(BigInt(csize), 8);
      dd.writeBigUInt64LE(BigInt(usize), 16);
    } else {
      dd.writeUInt32LE(csize, 8);
      dd.writeUInt32LE(usize, 12);
    }
    await this.raw(dd);
    this.cd.push(this.centralRecord({ nameBuf, flags, method, dos, crc, csize, usize, localOffset, z64, extAttr: (((0o100000 | (mode ?? 0o644)) << 16) >>> 0) }));
    this.meta.push({ path: nm, dir: false, size: usize, packed: csize, mtime, enc });
    return { size: usize, packed: csize };
  }

  centralRecord({ nameBuf, flags, method, dos, crc, csize, usize, localOffset, z64, extAttr }) {
    const needOffset = localOffset >= U32;
    const fields = [];
    if (z64) fields.push(BigInt(usize), BigInt(csize));
    if (needOffset) fields.push(BigInt(localOffset));
    let extra = Buffer.alloc(0);
    if (fields.length) {
      extra = Buffer.alloc(4 + fields.length * 8);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(fields.length * 8, 2);
      fields.forEach((v, i) => extra.writeBigUInt64LE(v, 4 + i * 8));
    }
    const b = Buffer.alloc(46);
    b.writeUInt32LE(0x02014b50, 0);
    b.writeUInt16LE((3 << 8) | (fields.length ? 45 : 20), 4);
    b.writeUInt16LE(fields.length ? 45 : method === 8 || flags & 1 ? 20 : 10, 6);
    b.writeUInt16LE(flags, 8);
    b.writeUInt16LE(method, 10);
    b.writeUInt16LE(dos.time, 12);
    b.writeUInt16LE(dos.date, 14);
    b.writeUInt32LE(crc, 16);
    b.writeUInt32LE(z64 ? U32 : csize, 20);
    b.writeUInt32LE(z64 ? U32 : usize, 24);
    b.writeUInt16LE(nameBuf.length, 28);
    b.writeUInt16LE(extra.length, 30);
    b.writeUInt32LE(extAttr, 38);
    b.writeUInt32LE(needOffset ? U32 : localOffset, 42);
    return Buffer.concat([b, nameBuf, extra]);
  }

  async finish() {
    const cdStart = this.offset;
    for (const rec of this.cd) await this.raw(rec);
    const cdSize = this.offset - cdStart;
    const count = this.cd.length;
    const big = count >= 0xffff || cdStart >= U32 || cdSize >= U32;
    if (big) {
      const z = Buffer.alloc(56);
      z.writeUInt32LE(0x06064b50, 0);
      z.writeBigUInt64LE(44n, 4);
      z.writeUInt16LE((3 << 8) | 45, 12);
      z.writeUInt16LE(45, 14);
      z.writeBigUInt64LE(BigInt(count), 24);
      z.writeBigUInt64LE(BigInt(count), 32);
      z.writeBigUInt64LE(BigInt(cdSize), 40);
      z.writeBigUInt64LE(BigInt(cdStart), 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(this.offset), 8);
      loc.writeUInt32LE(1, 16);
      await this.raw(Buffer.concat([z, loc]));
    }
    const e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0);
    e.writeUInt16LE(big ? 0xffff : count, 8);
    e.writeUInt16LE(big ? 0xffff : count, 10);
    e.writeUInt32LE(big ? U32 : cdSize, 12);
    e.writeUInt32LE(big ? U32 : cdStart, 16);
    e.writeUInt16LE(this.comment.length, 20);
    await this.raw(Buffer.concat([e, this.comment]));
    this.dest.end();
    await finished(this.dest);
    return this.meta;
  }
}

// ---------- TAR writer ----------
const octal = (n, len) => Buffer.from(n.toString(8).padStart(len - 1, "0").slice(-(len - 1)) + "\0", "latin1");

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body);
  let total = len + String(len).length;
  if (String(total).length !== String(len).length) total = len + String(total).length;
  return Buffer.from(`${total}${body}`, "utf8");
}

function tarBlock({ name, size, mtime, mode, type }) {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, "latin1");
  octal(mode, 8).copy(h, 100);
  octal(0, 8).copy(h, 108);
  octal(0, 8).copy(h, 116);
  octal(Math.min(size, 0o77777777777), 12).copy(h, 124);
  octal(Math.max(0, Math.floor(mtime / 1000)), 12).copy(h, 136);
  h.fill(0x20, 148, 156);
  h.write(type, 156, "latin1");
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  return h;
}

function* tarHeaderBlocks(e) {
  const full = e.dir ? `${e.name.replace(/\/+$/, "")}/` : e.name;
  const ascii = /^[\x20-\x7e]*$/.test(full);
  const records = [];
  let hdrName = full;
  if (!ascii || Buffer.byteLength(full) > 100) {
    records.push(paxRecord("path", full));
    hdrName = full.replace(/[^\x20-\x7e]/g, "_");
    if (hdrName.length > 100) hdrName = hdrName.slice(0, 99) + (e.dir ? "/" : "");
  }
  if (!e.dir && e.size > 0o77777777777) records.push(paxRecord("size", String(e.size)));
  if (records.length) {
    const data = Buffer.concat(records);
    yield tarBlock({ name: `PaxHeader/${hdrName.replace(/\//g, "_").slice(0, 80)}`, size: data.length, mtime: e.mtime, mode: 0o644, type: "x" });
    yield data;
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) yield Buffer.alloc(pad);
  }
  yield tarBlock({ name: hdrName, size: e.dir ? 0 : e.size, mtime: e.mtime, mode: e.mode ?? (e.dir ? 0o755 : 0o644), type: e.dir ? "5" : "0" });
}

// entries: [{ name, size, mtime, mode, dir, open: async () => Readable }]
async function writeTarGz(dest, entries, { level = 6, gzip = true, signal, onBytes } = {}) {
  async function* chunks() {
    for (const e of entries) {
      yield* tarHeaderBlocks(e);
      if (e.dir || e.size === 0) continue;
      let n = 0;
      const src = await e.open();
      for await (const chunk of src) {
        n += chunk.length;
        if (n > e.size) throw zerr("CHANGED", `"${e.name}" changed while it was being archived.`);
        onBytes?.(chunk.length);
        yield chunk;
      }
      if (n !== e.size) throw zerr("CHANGED", `"${e.name}" changed while it was being archived.`);
      const pad = (512 - (e.size % 512)) % 512;
      if (pad) yield Buffer.alloc(pad);
    }
    yield Buffer.alloc(1024);
  }
  const parts = [Readable.from(chunks(), { objectMode: false })];
  if (gzip) parts.push(zlib.createGzip({ level }));
  await pipeline(...parts, dest, { signal });
}

// ---------- TAR / GZIP reader ----------
class ByteReader {
  constructor(readable) {
    this.it = readable[Symbol.asyncIterator]();
    this.buf = Buffer.alloc(0);
    this.done = false;
  }
  async fill() {
    const { value, done } = await this.it.next();
    if (done) {
      this.done = true;
      return false;
    }
    this.buf = this.buf.length ? Buffer.concat([this.buf, value]) : value;
    return true;
  }
  async read(n) {
    while (this.buf.length < n && !this.done) await this.fill();
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(out.length);
    return out;
  }
  async consume(n, fn) {
    let left = n;
    while (left > 0) {
      if (!this.buf.length && !(await this.fill())) throw zerr("TRUNCATED", "The archive ends unexpectedly (it is truncated or damaged).");
      const take = this.buf.subarray(0, Math.min(left, this.buf.length));
      this.buf = this.buf.subarray(take.length);
      left -= take.length;
      if (fn) await fn(take);
    }
  }
  close() {
    this.it.return?.();
  }
}

function parseTarNumber(buf) {
  if (buf[0] & 0x80) {
    let v = buf[0] & 0x7f;
    for (let i = 1; i < buf.length; i++) v = v * 256 + buf[i]; // base-256 (huge files)
    return v;
  }
  const s = buf.toString("latin1").replace(/\0.*$/s, "").trim();
  return s ? parseInt(s, 8) || 0 : 0;
}
const cstr = (buf) => buf.toString("utf8").replace(/\0.*$/s, "");

function tarChecksumOk(h) {
  const stored = parseTarNumber(h.subarray(148, 156));
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < 512; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : h[i];
    unsigned += b;
    signed += b > 127 ? b - 256 : b;
  }
  return stored === unsigned || stored === signed;
}

function looksLikeTar(h) {
  return h.length >= 512 && tarChecksumOk(h) && (h.subarray(257, 262).toString("latin1") === "ustar" || /^[\x20-\x7e]/.test(String.fromCharCode(h[0])));
}

// onFile({ path, size, mtime, mode }) -> async (chunk) => void | null   (null = skip the data)
// onDir({ path, mtime })
async function readTar(readable, { onFile, onDir, onLink, maxEntries = 100000 }) {
  const r = new ByteReader(readable);
  let pax = {};
  let longName = null;
  let count = 0;
  try {
    for (;;) {
      const h = await r.read(512);
      if (h.length < 512 || h.every((b) => b === 0)) break;
      if (!tarChecksumOk(h)) throw zerr("BAD_TAR", count ? "The TAR archive is damaged (bad header)." : "This is not a TAR archive.");
      const type = String.fromCharCode(h[156] || 48);
      let size = parseTarNumber(h.subarray(124, 136));
      const padded = Math.ceil(size / 512) * 512;
      if (type === "x" || type === "L" || type === "K" || type === "g") {
        if (size > 1024 * 1024) throw zerr("BAD_TAR", "Oversized TAR metadata block.");
        const data = (await r.read(padded)).subarray(0, size);
        if (data.length < size) throw zerr("TRUNCATED", "The archive ends unexpectedly (it is truncated or damaged).");
        if (type === "L") longName = cstr(data);
        else if (type === "x") {
          for (let o = 0; o < data.length; ) {
            const sp = data.indexOf(0x20, o);
            const len = parseInt(data.subarray(o, sp).toString(), 10);
            if (!(len > 0) || sp < 0) break;
            const rec = data.subarray(sp + 1, o + len - 1).toString("utf8");
            const eq = rec.indexOf("=");
            if (eq > 0) pax[rec.slice(0, eq)] = rec.slice(eq + 1);
            o += len;
          }
        }
        continue;
      }
      let name = pax.path ?? longName;
      if (name == null) {
        name = cstr(h.subarray(0, 100));
        const prefix = h.subarray(257, 262).toString("latin1") === "ustar" ? cstr(h.subarray(345, 500)) : "";
        if (prefix) name = `${prefix}/${name}`;
      }
      if (pax.size != null) size = Number(pax.size) || size;
      const mtime = (pax.mtime != null ? parseFloat(pax.mtime) : parseTarNumber(h.subarray(136, 148))) * 1000;
      const mode = parseTarNumber(h.subarray(100, 108)) & 0o7777;
      const dataLen = Math.ceil(size / 512) * 512;
      pax = {};
      longName = null;

      const norm = normalizeEntryPath(name);
      const isFile = type === "0" || type === "7" || h[156] === 0;
      if ((isFile || type === "5") && ++count > maxEntries) throw zerr("TOO_MANY", `Too many files in this archive (limit ${maxEntries.toLocaleString("en-US")}).`);
      if (type === "5" && norm.path) {
        await onDir?.({ path: norm.path, mtime });
        continue;
      }
      if (!isFile || !norm.path) {
        if (type === "1" || type === "2") onLink?.(); // hard / symbolic links are never extracted
        await r.consume(dataLen); // links, devices, sparse… are not extracted
        continue;
      }
      if (norm.dir) {
        await r.consume(dataLen);
        await onDir?.({ path: norm.path, mtime });
        continue;
      }
      const sink = await onFile({ path: norm.path, size, mtime, mode });
      let left = size;
      await r.consume(dataLen, async (chunk) => {
        const useful = Math.min(chunk.length, Math.max(left, 0));
        left -= useful;
        if (sink && useful) await sink(useful === chunk.length ? chunk : chunk.subarray(0, useful));
      });
      await sink?.end?.();
    }
  } finally {
    r.close();
  }
}

// What kind of archive is this? (by content, never by extension)
async function sniffArchive(filePath) {
  const fh = await fs.open(filePath, "r");
  try {
    const head = Buffer.alloc(512);
    const { bytesRead } = await fh.read(head, 0, 512, 0);
    const h = head.subarray(0, bytesRead);
    if (h.length >= 4 && h[0] === 0x50 && h[1] === 0x4b && [3, 5, 7].includes(h[2]) && [4, 6, 8].includes(h[3])) return "zip";
    if (h.length >= 2 && h[0] === 0x1f && h[1] === 0x8b) {
      const inner = await gunzipHead(filePath);
      return looksLikeTar(inner) ? "tgz" : "gz";
    }
    if (h.length >= 6 && h.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return "7z";
    if (h.length >= 6 && h.subarray(0, 4).toString("latin1") === "Rar!") return "rar";
    if (h.length >= 3 && h.subarray(0, 3).toString("latin1") === "BZh") return "bz2";
    if (h.length >= 6 && h.subarray(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]))) return "xz";
    if (h.length >= 512 && looksLikeTar(h) && h.subarray(257, 262).toString("latin1") === "ustar") return "tar";
    if (h.length >= 512 && looksLikeTar(h)) return "tar";
    return "unknown";
  } finally {
    await fh.close();
  }
}

async function gunzipHead(filePath) {
  const gz = zlib.createGunzip();
  const src = createReadStream(filePath, { highWaterMark: 64 * 1024 });
  const chunks = [];
  let n = 0;
  try {
    src.on("error", () => gz.destroy());
    src.pipe(gz);
    for await (const c of gz) {
      chunks.push(c);
      n += c.length;
      if (n >= 512) break;
    }
  } catch {
    /* not a valid gzip stream */
  } finally {
    src.destroy();
    gz.destroy();
  }
  return Buffer.concat(chunks).subarray(0, 512);
}

// ======================================================================
// CONFIG  (all overridable from .env — nothing is stored, no cloud, no database)
// ======================================================================
const MB = 1024 * 1024;
const IS_PROD = process.env.NODE_ENV === "production";
const MAX_FILES = Number(process.env.ZIP_MAX_FILES || 20000); // files in one "create" job
const MAX_FILE_MB = Number(process.env.ZIP_MAX_FILE_MB || 2048); // one uploaded file
const MAX_TOTAL_MB = Number(process.env.ZIP_MAX_TOTAL_MB || 4096); // everything in one "create" job
const MAX_ARCHIVE_MB = Number(process.env.ZIP_MAX_ARCHIVE_MB || 4096); // an uploaded archive
const MAX_EXTRACT_MB = Number(process.env.ZIP_MAX_EXTRACT_MB || 8192); // uncompressed budget (zip-bomb guard)
const MAX_ENTRIES = Number(process.env.ZIP_MAX_ENTRIES || 100000);
const LIST_LIMIT = Number(process.env.ZIP_LIST_LIMIT || 20000); // entries sent to the browser
const CONCURRENCY = Math.max(1, Number(process.env.ZIP_CONCURRENCY || 2));
const MAX_QUEUE = Number(process.env.ZIP_MAX_QUEUE || 20);
const MAX_SESSIONS = Number(process.env.ZIP_MAX_SESSIONS || 60);
const JOB_TTL_MS = Number(process.env.ZIP_TTL_MIN || 30) * 60_000; // kept this long after the last view
const UPLOAD_IDLE_MS = Number(process.env.ZIP_UPLOAD_IDLE_MIN || 30) * 60_000;
const JOB_TIMEOUT_MS = Number(process.env.ZIP_TIMEOUT_MIN || 60) * 60_000;
const RATE_PER_MIN = Number(process.env.ZIP_RATE_PER_MIN || 60);
const PREVIEW_MAX = Number(process.env.ZIP_PREVIEW_MAX_MB || 512) * MB; // largest file we unpack for preview
const CACHE_MAX = Number(process.env.ZIP_CACHE_MAX_MB || 1024) * MB; // preview cache per job
const TEXT_BYTES = 256 * 1024;
const UPLOAD_PARALLEL = Number(process.env.ZIP_UPLOAD_PARALLEL || 4);

const debug = (...a) => {
  if (!IS_PROD) console.log(...a);
};
const fail = (message, code, status) => Object.assign(new Error(message), { code, status });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rmDir = (dir) =>
  dir ? fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) : Promise.resolve();
const router = Router();

const LEVELS = { store: 0, fast: 1, normal: 6, max: 9 };
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|ehthumbs\.db|desktop\.ini|__MACOSX|\._[^/]*|\.Spotlight-V100|\.Trashes|\.fseventsd)(\/|$)/i;
const PACKED_EXT = new Set(
  "zip 7z rar gz tgz bz2 xz zst lz4 cab jar apk aab war ear docx xlsx pptx odt ods odp epub jpg jpeg png gif webp avif heic heif jxl mp3 aac m4a ogg opus flac wma mp4 m4v mov mkv avi webm wmv flv mpg mpeg 3gp woff woff2 pdf".split(" ")
);

// ---------- what the viewer may show ----------
const MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", ogv: "video/ogg", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg",
  pdf: "application/pdf",
};
const TEXT_EXT = new Set(
  ("txt md markdown json jsonc csv tsv log xml html htm css scss less js mjs cjs ts tsx jsx vue svelte py rb php java kt c h cpp hpp cs go rs swift sh bash zsh bat cmd ps1 " +
    "yml yaml toml ini cfg conf env properties sql graphql srt vtt tex bib rst gitignore dockerfile makefile gradle lock ipynb").split(" ")
);
const kindOf = (p) => {
  const ext = extOf(p);
  const m = MIME[ext];
  if (m) return m.startsWith("image/") ? "image" : m.startsWith("video/") ? "video" : m.startsWith("audio/") ? "audio" : "pdf";
  const base = path.posix.basename(p).toLowerCase();
  return TEXT_EXT.has(ext) || TEXT_EXT.has(base) ? "text" : "file";
};
const extOf = (p) => path.posix.extname(p).slice(1).toLowerCase();
const cleanName = (s, fallback = "archive") =>
  (String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim().slice(0, 120)) || fallback;
const stripArchiveExt = (n) => n.replace(/\.(tar\.gz|tar\.bz2|tar\.xz|tgz|tar|zip|7z|rar|gz|bz2|xz)$/i, "");

// ======================================================================
// Capabilities (detected once; tells you exactly what is missing)
// ======================================================================
const caps = { sevenZip: null };

function killTree(child) {
  if (!child || child.pid == null || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
    return;
  }
  const send = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        /* gone */
      }
    }
  };
  send("SIGTERM");
  setTimeout(() => send("SIGKILL"), 4000).unref();
}

function probe(cmd) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    let child;
    try {
      child = spawn(cmd, [], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch {
      return finish(false);
    }
    const timer = setTimeout(() => {
      killTree(child);
      finish(false);
    }, 8000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", () => finish(false));
    child.on("close", () => finish(/7-Zip|p7zip/i.test(out)));
  });
}

async function findSevenZip() {
  const list = [
    process.env.SEVENZIP_PATH,
    ...(process.platform === "win32"
      ? ["C:\\Program Files\\7-Zip\\7z.exe", "C:\\Program Files (x86)\\7-Zip\\7z.exe"]
      : process.platform === "darwin"
      ? ["/opt/homebrew/bin/7zz", "/usr/local/bin/7zz", "/opt/homebrew/bin/7z"]
      : []),
    "7zz",
    "7z",
    "7za",
  ].filter(Boolean);
  for (const c of list) {
    if (path.isAbsolute(c)) {
      try {
        await fs.access(c);
      } catch {
        continue;
      }
    }
    if (await probe(c)) return c;
  }
  return null;
}

const capsReady = (async () => {
  caps.sevenZip = await findSevenZip();
  console.log(
    `[ZIP] zip/tar/gz engine: built-in | CRC-32: ${typeof zlib.crc32 === "function" ? "native" : "JS fallback"} | 7-Zip: ${
      caps.sevenZip || "not found (RAR, 7z, XZ, BZ2 and AES-encrypted ZIPs are disabled — set SEVENZIP_PATH to enable)"
    }`
  );
})();

// ======================================================================
// Request helpers
// ======================================================================
const GONE = new Set(["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE", "ABORT_ERR", "ERR_STREAM_DESTROYED", "EPIPE"]);
function sendErr(res, err) {
  if (GONE.has(err.code) || res.destroyed || res.socket?.destroyed) {
    debug("[ZIP] client went away:", err.code || err.message); // an aborted upload/download is normal, not an error
    return;
  }
  if (res.headersSent) {
    try {
      res.destroy(err);
    } catch {
      /* already closed */
    }
    return;
  }
  const status =
    err.status || (err.code === "PASSWORD_REQUIRED" || err.code === "WRONG_PASSWORD" ? 401 : err.code === "UNSUPPORTED_METHOD" ? 422 : 500);
  if (status >= 500) console.error("[ZIP]", err);
  if (status === 413) res.set("Connection", "close");
  res.status(status).json({
    error: status >= 500 && IS_PROD && !err.code ? "Server error" : err.message || "Server error",
    code: err.code || null,
  });
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => sendErr(res, err));

async function receiveBody(req, dest, maxBytes) {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes)
    throw fail(`That file is too large (limit ${Math.round(maxBytes / MB).toLocaleString("en-US")} MB).`, "TOO_LARGE", 413);
  let n = 0;
  const limiter = new Transform({
    transform(chunk, _e, cb) {
      n += chunk.length;
      if (n > maxBytes) return cb(fail(`That file is too large (limit ${Math.round(maxBytes / MB).toLocaleString("en-US")} MB).`, "TOO_LARGE", 413));
      cb(null, chunk);
    },
  });
  await pipeline(req, limiter, createWriteStream(dest));
  return n;
}

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= RATE_PER_MIN) {
    res.set("Retry-After", "20");
    return res.status(429).json({ error: "Too many requests. Please wait a moment." });
  }
  arr.push(now);
  hits.set(req.ip, arr);
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of hits) if (!arr.some((t) => now - t < 60_000)) hits.delete(ip);
}, 60_000).unref();

// ======================================================================
// Jobs
// ======================================================================
const jobs = new Map();
const queue = [];
let active = 0;

async function createJob(kind) {
  const job = {
    id: crypto.randomUUID(), kind, status: "uploading", progress: 0, message: "Waiting for files", queuePosition: 0,
    workDir: await fs.mkdtemp(path.join(os.tmpdir(), "zipc-job-")),
    files: new Map(), nextFile: 0, bytesIn: 0, options: null,
    archivePath: null, archiveName: null, format: null, outputName: null, sizeBytes: 0,
    entries: [], stats: null, zip: null, noAccess: false,
    password: null, encrypted: false, needsPassword: false, errorCode: null,
    verify: null, selections: new Map(), cache: new Map(), cacheBytes: 0,
    cancelled: false, ac: new AbortController(), child: null, timedOut: false,
    expiresAt: Date.now() + UPLOAD_IDLE_MS,
  };
  if (kind === "create") await fs.mkdir(path.join(job.workDir, "in"));
  jobs.set(job.id, job);
  return job;
}

const touch = (job) => {
  job.expiresAt = Date.now() + (job.status === "uploading" ? UPLOAD_IDLE_MS : JOB_TTL_MS);
};

async function dropJob(job) {
  job.cancelled = true;
  job.ac.abort();
  const qi = queue.indexOf(job.id);
  if (qi >= 0) queue.splice(qi, 1);
  killTree(job.child);
  jobs.delete(job.id);
  await rmDir(job.workDir);
  refreshQueue();
}

function refreshQueue() {
  queue.forEach((id, i) => {
    const j = jobs.get(id);
    if (!j) return;
    j.queuePosition = i + 1;
    j.message = `Waiting in queue — position ${i + 1}`;
  });
}

function enqueue(job) {
  job.status = "queued";
  job.message = "Queued";
  job.progress = Math.max(job.progress, 1);
  queue.push(job.id);
  pump();
}

function pump() {
  while (active < CONCURRENCY && queue.length) {
    const job = jobs.get(queue.shift());
    if (!job || job.cancelled) continue;
    active++;
    runJob(job).finally(() => {
      active--;
      pump();
    });
  }
  refreshQueue();
}

async function runJob(job) {
  job.status = "processing";
  job.queuePosition = 0;
  job.message = "Starting";
  job.ac = new AbortController();
  const timer = setTimeout(() => {
    job.timedOut = true;
    job.ac.abort();
    killTree(job.child);
  }, JOB_TIMEOUT_MS);
  try {
    if (job.kind === "create") await runCreate(job);
    else await runOpen(job);
    if (job.cancelled) return;
    job.status = "done";
    job.progress = 100;
    job.message = "Ready";
    touch(job);
    console.log(`[ZIP ${job.id.slice(0, 8)}] ${job.kind} done — ${job.stats?.files ?? 0} files, ${job.format}`);
  } catch (err) {
    if (job.cancelled) return rmDir(job.workDir);
    const e = job.timedOut ? fail("Processing took too long and was stopped.", "TIMEOUT") : err;
    console.error(`[ZIP ${job.id.slice(0, 8)}] FAILED: ${e.message}`);
    job.status = "error";
    job.message = e.message;
    job.errorCode = e.code || null;
    job.progress = 0;
    job.expiresAt = Date.now() + JOB_TTL_MS;
    if (job.needsPassword && job.archivePath) return undefined; // keep the upload so the password can be tried
    await rmDir(job.workDir);
  } finally {
    clearTimeout(timer);
    job.child = null;
  }
  return undefined;
}

// ---------- entries ----------
function finalizeEntries(raw) {
  const kept = [];
  let links = 0;
  for (const e of raw) {
    if (e.link) links++;
    else kept.push(e);
  }
  dedupePaths(kept);
  kept.forEach((e, i) => {
    e.i = i;
    e.kind = e.dir ? "dir" : kindOf(e.path);
  });
  return { entries: kept, links };
}

function computeStats(job, links = 0) {
  let files = 0;
  let folders = 0;
  let size = 0;
  for (const e of job.entries) {
    if (e.dir) folders++;
    else {
      files++;
      size += e.size;
    }
  }
  const archiveSize = job.sizeBytes || 0;
  job.stats = { files, folders, size, archiveSize, saved: size > 0 && archiveSize > 0 ? Math.max(0, 1 - archiveSize / size) : 0, links };
}

const publicEntry = (e) => ({
  i: e.i, path: e.path, dir: !!e.dir, size: e.size, packed: e.packed ?? null, mtime: e.mtime || 0,
  enc: !!e.enc, aes: !!e.aes && !e.disk, kind: e.kind,
});

// ---------- CREATE ----------
async function runCreate(job) {
  const o = job.options;
  const prefix = o.wrapFolder ? `${cleanName(stripArchiveExt(o.name), "archive")}/` : "";
  let list = [...job.files.entries()].map(([p, f]) => ({ p, ...f }));
  let skipped = 0;
  if (o.skipJunk) {
    const keep = list.filter((f) => !JUNK.test(f.p));
    skipped = list.length - keep.length;
    list = keep;
  }
  if (!list.length) throw fail("Nothing left to archive after skipping system files.", "EMPTY", 400);
  list.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));

  const total = list.reduce((s, f) => s + f.size, 0);
  const ext = o.format === "zip" ? ".zip" : o.format === "tar.gz" ? ".tar.gz" : ".tar";
  const outPath = path.join(job.workDir, `output${ext}`);
  const level = LEVELS[o.level] ?? 6;
  let doneBytes = 0;
  let idx = 0;
  const bump = (n) => {
    doneBytes += n;
    job.progress = Math.min(96, 2 + 94 * (total ? doneBytes / total : idx / list.length));
  };
  const inPath = (f) => path.join(job.workDir, "in", String(f.n));
  const dest = createWriteStream(outPath);

  try {
    if (o.format === "zip") {
      const zw = new ZipWriter(dest, { comment: "" });
      for (const f of list) {
        if (job.cancelled) throw fail("Cancelled", "CANCELLED");
        idx++;
        job.message = `Compressing ${idx} of ${list.length} · ${path.posix.basename(f.p)}`;
        const store = o.level === "store" || (o.smartStore && PACKED_EXT.has(extOf(f.p)));
        await zw.addEntry({
          name: prefix + f.p, source: createReadStream(inPath(f), { highWaterMark: 256 * 1024 }), size: f.size,
          mtime: f.mtime, store, level: level || 6, password: o.password || null, signal: job.ac.signal, onBytes: bump,
        });
        fs.rm(inPath(f), { force: true }).catch(() => {});
      }
      job.message = "Finishing archive";
      await zw.finish();
    } else {
      const entries = list.map((f) => ({
        name: prefix + f.p, size: f.size, mtime: f.mtime, mode: 0o644,
        open: async () => {
          idx++;
          job.message = `Packing ${idx} of ${list.length} · ${path.posix.basename(f.p)}`;
          return createReadStream(inPath(f), { highWaterMark: 256 * 1024 });
        },
      }));
      await writeTarGz(dest, entries, { level: level || 6, gzip: o.format === "tar.gz", signal: job.ac.signal, onBytes: bump });
    }
  } catch (err) {
    dest.destroy();
    throw err;
  }

  const st = await fs.stat(outPath);
  if (!st.size) throw fail("The archive came out empty.", "EMPTY");
  job.outputPath = outPath;
  job.sizeBytes = st.size;
  job.format = o.format;
  job.outputName = `${cleanName(stripArchiveExt(o.name))}${ext}`;
  job.password = o.password || null;
  job.encrypted = !!o.password;

  let links = 0;
  if (o.format === "zip") {
    job.message = "Checking the finished archive";
    job.zip = await readZipDirectory(outPath, { maxEntries: MAX_ENTRIES }); // re-read our own output: proves the index is valid
    job.archivePath = outPath;
    const r = finalizeEntries(job.zip.entries);
    job.entries = r.entries;
    links = r.links;
    if (job.entries.filter((e) => !e.dir).length !== list.length) throw fail("The finished archive does not match the files that were added.", "MISMATCH");
  } else {
    job.noAccess = true;
    job.entries = finalizeEntries(list.map((f) => ({ path: prefix + f.p, dir: false, size: f.size, packed: null, mtime: f.mtime }))).entries;
  }
  computeStats(job, links);
  job.stats.skipped = skipped;
  job.files.clear();
  await rmDir(path.join(job.workDir, "in"));
}

// ---------- OPEN ----------
async function runOpen(job) {
  job.message = "Detecting format";
  const kind = await sniffArchive(job.archivePath);
  job.format = kind;
  if (kind === "zip") {
    job.message = "Reading the archive index";
    job.zip = await readZipDirectory(job.archivePath, { maxEntries: MAX_ENTRIES });
    if (job.zip.entries.some((e) => e.aes && !e.dir)) {
      if (!caps.sevenZip) throw fail("This ZIP uses AES encryption. Install 7-Zip on the server (set SEVENZIP_PATH) to open it.", "NEEDS_7Z", 422);
      return extractWith7z(job);
    }
    const r = finalizeEntries(job.zip.entries);
    job.entries = r.entries;
    job.encrypted = job.entries.some((e) => e.enc);
    computeStats(job, r.links);
    return undefined;
  }
  if (kind === "tar" || kind === "tgz" || kind === "gz") return extractTarLike(job, kind);
  if (kind === "unknown" && !caps.sevenZip) throw fail("This file is not a ZIP, TAR or GZ archive.", "UNSUPPORTED", 415);
  if (!caps.sevenZip) throw fail(`.${kind} archives need 7-Zip on the server. Install it and set SEVENZIP_PATH to enable them.`, "NEEDS_7Z", 422);
  return extractWith7z(job);
}

async function extractTarLike(job, kind) {
  const outDir = path.join(job.workDir, "out");
  await fs.mkdir(outDir, { recursive: true });
  const budget = MAX_EXTRACT_MB * MB;
  const archiveSize = Math.max(job.sizeBytes, 1);
  let read = 0;
  let written = 0;
  const raw = [];
  let linkCount = 0;
  const src = createReadStream(job.archivePath, { highWaterMark: 256 * 1024 });
  src.on("data", (c) => {
    read += c.length;
    job.progress = Math.min(95, 3 + 92 * (read / archiveSize));
    job.message = `Extracting · ${raw.length.toLocaleString("en-US")} files`;
  });
  let stream = src;
  if (kind !== "tar") {
    const gz = zlib.createGunzip();
    pipeline(src, gz, { signal: job.ac.signal }).catch((err) => gz.destroy(err));
    stream = gz;
  } else {
    job.ac.signal.addEventListener("abort", () => src.destroy(), { once: true });
  }

  const sinkFor = (file, ws) => {
    const write = async (chunk) => {
      written += chunk.length;
      if (written > budget) throw fail(`The archive expands to more than ${MAX_EXTRACT_MB.toLocaleString("en-US")} MB. Extraction was stopped to protect the server.`, "TOO_BIG", 413);
      if (!ws.write(chunk)) await once(ws, "drain");
    };
    write.end = async () => {
      ws.end();
      await finished(ws);
    };
    return write;
  };

  if (kind === "gz") {
    const base = stripArchiveExt(cleanName(job.archiveName, "file")) || "file";
    const file = path.join(outDir, "0");
    const ws = createWriteStream(file);
    const sink = sinkFor(file, ws);
    for await (const chunk of stream) await sink(chunk);
    await sink.end();
    raw.push({ path: base, dir: false, size: written, packed: null, mtime: Date.now(), disk: file });
  } else {
    await readTar(stream, {
      maxEntries: MAX_ENTRIES,
      onLink: () => linkCount++,
      onDir: ({ path: p, mtime }) => raw.push({ path: p, dir: true, size: 0, packed: null, mtime }),
      onFile: ({ path: p, size, mtime, mode }) => {
        const file = path.join(outDir, String(raw.length)); // stored by number: entry names never touch the file system
        const ws = createWriteStream(file);
        raw.push({ path: p, dir: false, size, packed: null, mtime, mode, disk: file });
        return sinkFor(file, ws);
      },
    });
  }
  if (!raw.length) throw fail("The archive is empty.", "EMPTY", 422);
  const r = finalizeEntries(raw);
  job.entries = r.entries;
  computeStats(job, r.links + linkCount);
  await fs.rm(job.archivePath, { force: true }).catch(() => {}); // everything is on disk now
  job.archivePath = null;
}

async function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let names = [];
    try {
      names = await fs.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const n of names) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) stack.push(p);
      else if (n.isFile()) total += (await fs.stat(p).catch(() => ({ size: 0 }))).size;
    }
  }
  return total;
}

async function extractWith7z(job) {
  const outDir = path.join(job.workDir, "out7");
  await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(outDir, { recursive: true });
  const budget = MAX_EXTRACT_MB * MB;
  const archiveSize = Math.max(job.sizeBytes, 1);
  const args = ["x", "-y", "-bd", "-aoa", `-o${outDir}`];
  if (job.password) args.push(`-p${job.password}`);
  args.push("--", job.archivePath);

  let tail = "";
  let tooBig = false;
  job.message = "Extracting with 7-Zip";
  const code = await new Promise((resolve, reject) => {
    const child = spawn(caps.sevenZip, args, {
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
    });
    job.child = child;
    const grab = (d) => {
      tail = (tail + d).slice(-4000);
    };
    child.stdout.on("data", grab);
    child.stderr.on("data", grab);
    const watch = setInterval(async () => {
      const size = await dirSize(outDir);
      job.progress = Math.min(92, 5 + 85 * Math.min(1, size / (archiveSize * 3)));
      if (size > budget) {
        tooBig = true;
        killTree(child);
      }
    }, 700);
    child.on("error", (e) => {
      clearInterval(watch);
      reject(fail(`Could not start 7-Zip (${e.code || e.message}).`, "NEEDS_7Z"));
    });
    child.on("close", (c) => {
      clearInterval(watch);
      resolve(c);
    });
  });
  if (job.cancelled) throw fail("Cancelled", "CANCELLED");
  if (tooBig) throw fail(`The archive expands to more than ${MAX_EXTRACT_MB.toLocaleString("en-US")} MB. Extraction was stopped to protect the server.`, "TOO_BIG", 413);
  if (code !== 0 && code !== 1) {
    if (/wrong password|enter password|encrypted|can not open encrypted/i.test(tail)) {
      job.needsPassword = true;
      throw fail(job.password ? "Wrong password." : "This archive is password-protected.", job.password ? "WRONG_PASSWORD" : "PASSWORD_REQUIRED", 401);
    }
    const line = tail.split(/\r?\n/).filter((l) => /error|can not|unsupported|cannot/i.test(l)).pop() || "7-Zip could not open this file.";
    throw fail(line.trim().slice(0, 200), "EXTRACT_FAILED", 422);
  }
  job.needsPassword = false;

  const raw = [];
  const walk = async (dir, rel) => {
    const names = await fs.readdir(dir, { withFileTypes: true });
    if (!names.length && rel) raw.push({ path: rel, dir: true, size: 0, packed: null, mtime: Date.now() });
    for (const n of names) {
      const p = path.join(dir, n.name);
      const r = rel ? `${rel}/${n.name}` : n.name;
      if (n.isSymbolicLink()) {
        await fs.rm(p, { force: true }).catch(() => {});
        raw.push({ path: r, link: true });
      } else if (n.isDirectory()) await walk(p, r);
      else if (n.isFile()) {
        const st = await fs.stat(p);
        raw.push({ path: normalizeEntryPath(r).path, dir: false, size: st.size, packed: null, mtime: st.mtimeMs, disk: p });
      }
    }
  };
  await walk(outDir, "");
  if (!raw.some((e) => !e.link)) throw fail("The archive is empty.", "EMPTY", 422);
  const r = finalizeEntries(raw);
  job.zip = null;
  job.entries = r.entries;
  computeStats(job, r.links);
  await fs.rm(job.archivePath, { force: true }).catch(() => {});
  job.archivePath = null;
  return undefined;
}

// ---------- reading single entries ----------
const getEntry = (job, i) => {
  const n = Number(i);
  return Number.isInteger(n) && n >= 0 && n < job.entries.length ? job.entries[n] : null;
};

async function entryStream(job, e, opts = {}) {
  if (e.disk) return createReadStream(e.disk, opts);
  return openZipEntry(job.archivePath, e, { password: job.password });
}

function requireAccess(job) {
  if (job.status !== "done") throw fail("Not ready yet.", "NOT_READY", 409);
  if (job.noAccess) throw fail("Browsing is only available for ZIP archives. Download the file instead.", "NO_ACCESS", 409);
}
function requireReadable(job, e) {
  if (e.aes && !e.disk) throw fail("This entry uses AES encryption (7-Zip is needed to read it).", "UNSUPPORTED_METHOD", 422);
  if (e.enc && !e.disk && !job.password) throw fail("This file is password-protected. Enter the password first.", "PASSWORD_REQUIRED", 401);
}

function materialize(job, e) {
  if (e.disk) return Promise.resolve(e.disk);
  const cached = job.cache.get(e.i);
  if (cached) return cached;
  if (e.size > PREVIEW_MAX) return Promise.reject(fail("This file is too large to preview. Download it instead.", "TOO_LARGE", 413));
  if (job.cacheBytes + e.size > CACHE_MAX) return Promise.reject(fail("Preview cache is full. Download the file instead.", "TOO_LARGE", 413));
  job.cacheBytes += e.size;
  const dest = path.join(job.workDir, "cache", String(e.i));
  const p = (async () => {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await pipeline(await openZipEntry(job.archivePath, e, { password: job.password }), createWriteStream(`${dest}.part`));
    await fs.rename(`${dest}.part`, dest);
    return dest;
  })();
  p.catch(() => {
    job.cache.delete(e.i);
    job.cacheBytes -= e.size;
  });
  job.cache.set(e.i, p);
  return p;
}

async function sendEntry(res, job, e, mode) {
  touch(job);
  const name = path.posix.basename(e.path);
  const ext = extOf(e.path);
  const type = MIME[ext];
  const inline = mode === "preview" && !!type;
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  if (inline && ext === "svg") res.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
  if (inline) res.setHeader("Content-Disposition", "inline");
  else res.attachment(name);
  res.type(inline ? type : "application/octet-stream");

  const needsRanges = inline && ["video", "audio", "pdf"].includes(e.kind);
  if (e.disk || needsRanges) {
    const file = await materialize(job, e);
    return new Promise((resolve) =>
      res.sendFile(file, { dotfiles: "allow", acceptRanges: true }, (err) => {
        if (err && !res.headersSent) sendErr(res, err);
        resolve();
      })
    );
  }
  const stream = await entryStream(job, e);
  res.setHeader("Content-Length", String(e.size)); // exact: a failed CRC check cuts the response short instead of passing bad data
  await pipeline(stream, res).catch((err) => debug("[ZIP stream]", err.message));
  return undefined;
}

async function readTextPreview(job, e) {
  const stream = await entryStream(job, e, e.disk ? { start: 0, end: TEXT_BYTES } : undefined);
  const chunks = [];
  let n = 0;
  try {
    for await (const c of stream) {
      chunks.push(c);
      n += c.length;
      if (n > TEXT_BYTES) break;
    }
  } finally {
    stream.destroy();
  }
  let buf = Buffer.concat(chunks);
  const truncated = e.size > TEXT_BYTES || buf.length > TEXT_BYTES;
  if (buf.length > TEXT_BYTES) buf = buf.subarray(0, TEXT_BYTES);
  let enc = "utf-8";
  if (buf[0] === 0xff && buf[1] === 0xfe) enc = "utf-16le";
  else if (buf[0] === 0xfe && buf[1] === 0xff) {
    buf = Buffer.from(buf).swap16();
    enc = "utf-16le";
  }
  const sample = buf.subarray(0, 8000);
  if (enc === "utf-8" && sample.includes(0)) return { binary: true, size: e.size };
  const text = new TextDecoder(enc, { fatal: false }).decode(buf, { stream: truncated }).replace(/^\uFEFF/, "");
  return { binary: false, text, truncated, size: e.size, encoding: enc };
}

// ---------- integrity check ----------
async function runVerify(job) {
  const v = job.verify;
  const files = job.entries.filter((e) => !e.dir);
  for (const e of files) {
    if (job.cancelled || v.cancel) break;
    try {
      const s = await entryStream(job, e);
      for await (const c of s) v.done += c.length;
    } catch (err) {
      v.bad.push({ path: e.path, error: err.message });
      v.done += e.size;
      if (v.bad.length >= 20) break;
    }
    v.checked++;
  }
  v.state = v.bad.length ? "bad" : "ok";
}

// ---------- sweeping ----------
async function sweepStaleDirs(maxAgeMs) {
  const live = new Set([...jobs.values()].map((j) => j.workDir));
  let names = [];
  try {
    names = await fs.readdir(os.tmpdir());
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith("zipc-job-")) continue;
    const p = path.join(os.tmpdir(), n);
    if (live.has(p)) continue;
    try {
      if (Date.now() - (await fs.stat(p)).mtimeMs > maxAgeMs) await rmDir(p);
    } catch {
      /* ignore */
    }
  }
}
sweepStaleDirs(10 * 60_000);
setInterval(() => sweepStaleDirs(60 * 60_000), 30 * 60_000).unref();
setInterval(() => {
  const now = Date.now();
  for (const job of [...jobs.values()]) if (job.expiresAt && job.expiresAt < now && job.status !== "processing") dropJob(job);
}, 30_000).unref();

export async function shutdownZipConverter() {
  for (const job of [...jobs.values()]) await dropJob(job);
}

// ======================================================================
// ROUTES
// ======================================================================
router.param("jobId", (req, res, next, id) => {
  if (!UUID_RE.test(id)) return res.status(400).json({ error: "Invalid job id" });
  req.job = jobs.get(id) || null;
  next();
});
const need = (req) => {
  if (!req.job) throw fail("This job was not found or has expired.", "EXPIRED", 404);
  return req.job;
};

const view = (j) => ({
  id: j.id, kind: j.kind, status: j.status, progress: Math.round(j.progress), message: j.message,
  queuePosition: j.queuePosition || 0, format: j.format, archiveName: j.archiveName, outputName: j.outputName,
  sizeBytes: j.sizeBytes, stats: j.stats, encrypted: j.encrypted, passwordSet: !!j.password,
  needsPassword: j.needsPassword, errorCode: j.errorCode, browsable: j.status === "done" && !j.noAccess && j.entries.length > 0,
  entryCount: j.entries.length,
  upload: j.status === "uploading" ? { files: j.files.size, bytes: j.bytesIn } : null,
  verify: j.verify ? { state: j.verify.state, done: j.verify.done, total: j.verify.total, checked: j.verify.checked, files: j.verify.files, bad: j.verify.bad } : null,
});

// GET /info — what this server can do (the UI builds itself from this)
router.get("/info", wrap(async (_req, res) => {
  await capsReady;
  res.set("Cache-Control", "no-store").json({
    limits: { maxFiles: MAX_FILES, maxFileMb: MAX_FILE_MB, maxTotalMb: MAX_TOTAL_MB, maxArchiveMb: MAX_ARCHIVE_MB, maxExtractMb: MAX_EXTRACT_MB, ttlMin: Math.round(JOB_TTL_MS / 60_000), previewMaxMb: Math.round(PREVIEW_MAX / MB) },
    uploadParallel: UPLOAD_PARALLEL,
    levels: Object.keys(LEVELS),
    createFormats: ["zip", "tar.gz", "tar"],
    openExtensions: [".zip", ".tar", ".tar.gz", ".tgz", ".gz", ...(caps.sevenZip ? [".7z", ".rar", ".xz", ".bz2", ".tar.xz", ".tar.bz2", ".iso", ".cab", ".wim"] : [])],
    capabilities: { sevenZip: !!caps.sevenZip, zipPassword: true },
  });
}));

// POST /sessions — start a "create" job (files are uploaded one by one, then /create)
router.post("/sessions", rateLimit, wrap(async (_req, res) => {
  if ([...jobs.values()].filter((j) => j.kind === "create" && j.status === "uploading").length >= MAX_SESSIONS)
    throw fail("The server is busy. Please try again in a few minutes.", "BUSY", 503);
  const job = await createJob("create");
  res.status(201).json({ jobId: job.id });
}));

// POST /sessions/:jobId/files?path=…&mtime=…   (raw file bytes as the body)
router.post("/sessions/:jobId/files", wrap(async (req, res) => {
  const job = need(req);
  if (job.kind !== "create" || job.status !== "uploading") throw fail("This job is not accepting files.", "CLOSED", 409);
  const rel = normalizeEntryPath(String(req.query.path || ""));
  if (!rel.path || rel.dir || rel.path.length > 1024) throw fail("Invalid file path.", "BAD_PATH", 400);
  const prev = job.files.get(rel.path);
  if (!prev && job.files.size >= MAX_FILES) throw fail(`Too many files (limit ${MAX_FILES.toLocaleString("en-US")}).`, "TOO_MANY", 413);
  const n = prev ? prev.n : job.nextFile++;
  const dest = path.join(job.workDir, "in", String(n));
  let bytes;
  try {
    bytes = await receiveBody(req, dest, Math.min(MAX_FILE_MB, Math.max(1, Math.floor(MAX_TOTAL_MB - (job.bytesIn - (prev?.size || 0)) / MB + 1))) * MB);
  } catch (err) {
    await fs.rm(dest, { force: true }).catch(() => {});
    if (!prev) job.nextFile = Math.max(job.nextFile, n + 1);
    if (err.code === "TOO_LARGE" && !err.message.includes("limit")) err.message = "Total size limit reached.";
    throw err.code === "ERR_STREAM_PREMATURE_CLOSE" ? Object.assign(err, { status: 499 }) : err;
  }
  if (job.status !== "uploading") {
    await fs.rm(dest, { force: true }).catch(() => {});
    throw fail("This job is no longer accepting files.", "CLOSED", 409);
  }
  job.bytesIn += bytes - (prev?.size || 0);
  if (job.bytesIn > MAX_TOTAL_MB * MB) {
    job.bytesIn -= bytes - (prev?.size || 0);
    await fs.rm(dest, { force: true }).catch(() => {});
    throw fail(`The total size is over the limit (${MAX_TOTAL_MB.toLocaleString("en-US")} MB).`, "TOO_LARGE", 413);
  }
  const mt = Number(req.query.mtime);
  job.files.set(rel.path, { n, size: bytes, mtime: Number.isFinite(mt) && mt > 0 ? mt : Date.now() });
  touch(job);
  res.json({ ok: true, size: bytes, files: job.files.size, bytes: job.bytesIn });
}));

// POST /sessions/:jobId/create  { name, format, level, smartStore, skipJunk, wrapFolder, password }
router.post("/sessions/:jobId/create", wrap(async (req, res) => {
  const job = need(req);
  if (job.kind !== "create" || job.status !== "uploading") throw fail("This job was already started.", "CLOSED", 409);
  if (!job.files.size) throw fail("Add at least one file first.", "EMPTY", 400);
  const b = req.body || {};
  const format = ["zip", "tar.gz", "tar"].includes(b.format) ? b.format : "zip";
  const level = Object.hasOwn(LEVELS, b.level) ? b.level : "normal";
  const password = format === "zip" && typeof b.password === "string" && b.password ? b.password.slice(0, 128) : "";
  if (queue.length >= MAX_QUEUE) throw fail("The server is busy. Please try again in a few minutes.", "BUSY", 503);
  job.options = {
    name: cleanName(b.name, "archive"), format, level,
    smartStore: b.smartStore !== false, skipJunk: b.skipJunk !== false, wrapFolder: !!b.wrapFolder, password,
  };
  job.archiveName = job.options.name;
  enqueue(job);
  res.status(202).json({ jobId: job.id });
}));

// POST /open?name=archive.zip   (raw archive bytes as the body)
router.post("/open", rateLimit, wrap(async (req, res) => {
  await capsReady;
  if (queue.length >= MAX_QUEUE) throw fail("The server is busy. Please try again in a few minutes.", "BUSY", 503);
  const job = await createJob("open");
  job.archiveName = cleanName(req.query.name, "archive");
  job.archivePath = path.join(job.workDir, "archive.bin");
  try {
    job.sizeBytes = await receiveBody(req, job.archivePath, MAX_ARCHIVE_MB * MB);
    if (!job.sizeBytes) throw fail("That file is empty.", "EMPTY", 400);
  } catch (err) {
    await dropJob(job);
    throw err;
  }
  if (job.cancelled || !jobs.has(job.id)) return;
  enqueue(job);
  res.status(202).json({ jobId: job.id });
}));

router.get("/:jobId", wrap(async (req, res) => {
  const job = need(req);
  if (job.status !== "processing") touch(job);
  res.set("Cache-Control", "no-store").json(view(job));
}));

router.get("/:jobId/entries", wrap(async (req, res) => {
  const job = need(req);
  if (job.status !== "done") throw fail("Not ready yet.", "NOT_READY", 409);
  touch(job);
  const shown = job.entries.slice(0, LIST_LIMIT).map(publicEntry);
  res.set("Cache-Control", "no-store").json({ entries: shown, total: job.entries.length, truncated: job.entries.length > LIST_LIMIT, browsable: !job.noAccess });
}));

// POST /:jobId/password  { password }
router.post("/:jobId/password", wrap(async (req, res) => {
  const job = need(req);
  const pw = typeof req.body?.password === "string" ? req.body.password : "";
  if (!pw || pw.length > 256) throw fail("Enter a password.", "BAD_PASSWORD", 400);
  if (job.status === "error" && job.needsPassword && job.archivePath) {
    job.password = pw;
    job.status = "queued";
    job.errorCode = null;
    job.message = "Queued";
    job.progress = 1;
    queue.push(job.id);
    pump();
    return res.status(202).json({ ok: true, retry: true });
  }
  if (job.status !== "done") throw fail("Not ready yet.", "NOT_READY", 409);
  const probeEntry = job.entries.find((e) => e.enc && !e.aes && !e.disk);
  if (!probeEntry) throw fail("Nothing in this archive needs a password.", "NO_PASSWORD", 400);
  if (!(await zipEntryHeaderOk(job.archivePath, probeEntry, pw))) throw fail("Wrong password.", "WRONG_PASSWORD", 401);
  job.password = pw;
  touch(job);
  res.json({ ok: true });
}));

// POST /:jobId/verify — read every file and check its CRC-32
router.post("/:jobId/verify", wrap(async (req, res) => {
  const job = need(req);
  requireAccess(job);
  if (!job.archivePath || job.entries.some((e) => e.disk)) throw fail("Integrity checking is for ZIP archives. TAR and GZ are checked while they are read.", "NOT_ZIP", 409);
  if (job.entries.some((e) => e.enc && !job.password)) throw fail("Enter the password first.", "PASSWORD_REQUIRED", 401);
  if (job.verify?.state === "running") return res.status(202).json(view(job).verify);
  const files = job.entries.filter((e) => !e.dir);
  job.verify = { state: "running", done: 0, total: files.reduce((s, e) => s + e.size, 0), checked: 0, files: files.length, bad: [], cancel: false };
  touch(job);
  runVerify(job).catch((err) => {
    job.verify.state = "bad";
    job.verify.bad.push({ path: "", error: err.message });
  });
  return res.status(202).json(view(job).verify);
}));

// POST /:jobId/selection  { indices: [..] }  ->  { token }  (so a big selection fits in a normal download link)
router.post("/:jobId/selection", wrap(async (req, res) => {
  const job = need(req);
  requireAccess(job);
  const raw = Array.isArray(req.body?.indices) ? req.body.indices : [];
  const set = new Set();
  for (const v of raw) if (Number.isInteger(v) && v >= 0 && v < job.entries.length) set.add(v);
  if (!set.size) throw fail("Select at least one file.", "EMPTY", 400);
  const token = crypto.randomBytes(9).toString("hex");
  job.selections.set(token, [...set].sort((a, b) => a - b));
  while (job.selections.size > 30) job.selections.delete(job.selections.keys().next().value);
  touch(job);
  res.json({ token, count: set.size });
}));

// GET /:jobId/download            create: the finished archive
//                                 open:   ?format=zip|tgz|tar  [&sel=token] [&level=…]  — everything (or the selection) re-packed on the fly
router.get("/:jobId/download", wrap(async (req, res) => {
  const job = need(req);
  if (job.status !== "done") throw fail("Not ready yet.", "NOT_READY", 409);
  touch(job);

  if (job.kind === "create") {
    res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    res.attachment(job.outputName);
    res.type(job.format === "zip" ? "application/zip" : job.format === "tar" ? "application/x-tar" : "application/gzip");
    return new Promise((resolve) =>
      res.sendFile(job.outputPath, { dotfiles: "allow", acceptRanges: true }, (err) => {
        if (err && !res.headersSent) sendErr(res, err);
        resolve();
      })
    );
  }

  requireAccess(job);
  const fmt = ["zip", "tgz", "tar"].includes(req.query.format) ? req.query.format : "zip";
  let items = job.entries;
  if (req.query.sel) {
    const idx = job.selections.get(String(req.query.sel));
    if (!idx) throw fail("That selection expired. Select the files again.", "EXPIRED", 410);
    items = idx.map((i) => job.entries[i]).filter(Boolean);
  }
  if (!items.length) throw fail("Nothing to download.", "EMPTY", 400);
  const total = items.reduce((s, e) => s + e.size, 0);
  if (total > MAX_EXTRACT_MB * MB) throw fail(`That is more than ${MAX_EXTRACT_MB.toLocaleString("en-US")} MB. Select fewer files.`, "TOO_BIG", 413);
  for (const e of items) if (!e.dir) requireReadable(job, e);

  const level = LEVELS[req.query.level] ?? 6;
  const ext = fmt === "zip" ? ".zip" : fmt === "tgz" ? ".tar.gz" : ".tar";
  const base = cleanName(req.query.name, "") || `${cleanName(stripArchiveExt(job.archiveName))}${req.query.sel ? "-selection" : ""}`;
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  res.attachment(`${base}${ext}`);
  res.type(fmt === "zip" ? "application/zip" : fmt === "tar" ? "application/x-tar" : "application/gzip");
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });
  try {
    if (fmt === "zip") {
      const zw = new ZipWriter(res);
      for (const e of items) {
        if (ac.signal.aborted) throw fail("Client disconnected", "ABORTED");
        await zw.addEntry({
          name: e.path, dir: e.dir, size: e.size, mtime: e.mtime, mode: e.mode,
          source: e.dir ? null : await entryStream(job, e), store: level === 0 || PACKED_EXT.has(extOf(e.path)),
          level: level || 6, signal: ac.signal,
        });
      }
      await zw.finish();
    } else {
      const ents = items.map((e) => ({ name: e.path, dir: e.dir, size: e.size, mtime: e.mtime, mode: e.mode, open: () => entryStream(job, e) }));
      await writeTarGz(res, ents, { level: level || 6, gzip: fmt === "tgz", signal: ac.signal });
    }
  } catch (err) {
    if (!ac.signal.aborted) debug("[ZIP bundle]", err.message);
    sendErr(res, err);
  }
  return undefined;
}));

router.get("/:jobId/file/:index", wrap(async (req, res) => {
  const job = need(req);
  requireAccess(job);
  const e = getEntry(job, req.params.index);
  if (!e || e.dir) throw fail("File not found.", "NOT_FOUND", 404);
  requireReadable(job, e);
  await sendEntry(res, job, e, "download");
}));

router.get("/:jobId/file/:index/preview", wrap(async (req, res) => {
  const job = need(req);
  requireAccess(job);
  const e = getEntry(job, req.params.index);
  if (!e || e.dir) throw fail("File not found.", "NOT_FOUND", 404);
  requireReadable(job, e);
  if (!MIME[extOf(e.path)]) throw fail("No preview for this type of file.", "NO_PREVIEW", 415);
  await sendEntry(res, job, e, "preview");
}));

router.get("/:jobId/file/:index/text", wrap(async (req, res) => {
  const job = need(req);
  requireAccess(job);
  const e = getEntry(job, req.params.index);
  if (!e || e.dir) throw fail("File not found.", "NOT_FOUND", 404);
  requireReadable(job, e);
  touch(job);
  res.set("Cache-Control", "no-store").json(await readTextPreview(job, e));
}));

const drop = wrap(async (req, res) => {
  if (req.job) await dropJob(req.job);
  res.json({ ok: true });
});
router.post("/:jobId/cancel", drop);
router.post("/:jobId/cleanup", drop);

export default router;