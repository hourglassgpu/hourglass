// Minimal EVM toolkit with no dependencies: keccak-256, secp256k1 signing and recovery,
// RLP, legacy EIP-155 transactions and JSON-RPC. Used by the keeper bot.
// Files under api/_lib are not exposed as routes.
const crypto = require("crypto");

// ─── Keccak-256 ───
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];
const M64 = (1n << 64n) - 1n;
const rol = (x, n) => (n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64 : x);

function keccakF(A) {
  for (let r = 0; r < 24; r++) {
    const C = [0, 1, 2, 3, 4].map((x) => A[x][0] ^ A[x][1] ^ A[x][2] ^ A[x][3] ^ A[x][4]);
    const D = [0, 1, 2, 3, 4].map((x) => C[(x + 4) % 5] ^ rol(C[(x + 1) % 5], 1));
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) A[x][y] ^= D[x];
    const B = [[], [], [], [], []];
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y][(2 * x + 3 * y) % 5] = rol(A[x][y], ROT[x][y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) A[x][y] = B[x][y] ^ (~B[(x + 1) % 5][y] & M64 & B[(x + 2) % 5][y]);
    A[0][0] ^= RC[r];
  }
}
function keccak256(data) {
  const buf = Buffer.from(data);
  const rate = 136;
  const padLen = rate - (buf.length % rate);
  const p = Buffer.concat([buf, Buffer.alloc(padLen)]);
  p[buf.length] ^= 0x01;
  p[p.length - 1] |= 0x80;
  const A = [0, 1, 2, 3, 4].map(() => [0n, 0n, 0n, 0n, 0n]);
  for (let off = 0; off < p.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) A[i % 5][Math.floor(i / 5)] ^= p.readBigUInt64LE(off + 8 * i);
    keccakF(A);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(A[i % 5][Math.floor(i / 5)], 8 * i);
  return out;
}

// ─── secp256k1 ───
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
function powmod(b, e, m) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
const inv = (a, m = P) => powmod(a, m - 2n, m);
// Jacobian coordinates [X, Y, Z]; null is the point at infinity
function jDouble(p) {
  if (!p || p[1] === 0n) return null;
  const [X, Y, Z] = p;
  const S = mod(4n * X * Y * Y), Mv = mod(3n * X * X);
  const X3 = mod(Mv * Mv - 2n * S), Y3 = mod(Mv * (S - X3) - 8n * Y * Y * Y * Y);
  return [X3, Y3, mod(2n * Y * Z)];
}
function jAdd(p, q) {
  if (!p) return q; if (!q) return p;
  const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q;
  const Z1s = mod(Z1 * Z1), Z2s = mod(Z2 * Z2);
  const U1 = mod(X1 * Z2s), U2 = mod(X2 * Z1s), S1 = mod(Y1 * Z2s * Z2), S2 = mod(Y2 * Z1s * Z1);
  if (U1 === U2) return S1 === S2 ? jDouble(p) : null;
  const H = mod(U2 - U1), R = mod(S2 - S1), H2 = mod(H * H), H3 = mod(H2 * H);
  const X3 = mod(R * R - H3 - 2n * U1 * H2);
  return [X3, mod(R * (U1 * H2 - X3) - S1 * H3), mod(H * Z1 * Z2)];
}
function mul(k, pt) {
  let R = null, Q = [pt[0], pt[1], 1n];
  while (k > 0n) { if (k & 1n) R = jAdd(R, Q); Q = jDouble(Q); k >>= 1n; }
  if (!R) return null;
  const zi = inv(R[2]);
  return [mod(R[0] * zi * zi), mod(R[1] * zi * zi * zi)];
}
function addAffine(a, b) {
  const r = jAdd(a && [a[0], a[1], 1n], b && [b[0], b[1], 1n]);
  if (!r) return null;
  const zi = inv(r[2]);
  return [mod(r[0] * zi * zi), mod(r[1] * zi * zi * zi)];
}

const hex = (b) => "0x" + Buffer.from(b).toString("hex");
const toBuf = (h) => { let s = String(h).replace(/^0x/, ""); if (s.length % 2) s = "0" + s; return Buffer.from(s, "hex"); };
const big32 = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");
const fromBuf = (b) => (b.length ? BigInt("0x" + Buffer.from(b).toString("hex")) : 0n);

function pubToAddress(pt) {
  return "0x" + keccak256(Buffer.concat([big32(pt[0]), big32(pt[1])])).subarray(12).toString("hex");
}
function privToAddress(privHex) { return checksum(pubToAddress(mul(fromBuf(toBuf(privHex)), G))); }
function checksum(addr) {
  const a = addr.toLowerCase().replace(/^0x/, "");
  const h = keccak256(Buffer.from(a)).toString("hex");
  return "0x" + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join("");
}

// Sign a 32-byte hash. Returns { r, s, recovery } with low-s.
function sign(hash, privHex) {
  const d = fromBuf(toBuf(privHex)), z = fromBuf(hash);
  for (;;) {
    const k = mod(fromBuf(crypto.randomBytes(32)), N);
    if (k === 0n) continue;
    const R = mul(k, G);
    const r = mod(R[0], N);
    if (r === 0n) continue;
    let s = mod(inv(k, N) * (z + r * d), N);
    if (s === 0n) continue;
    let recovery = (R[1] & 1n ? 1 : 0) | (R[0] >= N ? 2 : 0);
    if (s > N / 2n) { s = N - s; recovery ^= 1; }
    return { r, s, recovery };
  }
}
function recover(hash, r, s, recovery) {
  const x = r + (recovery & 2 ? N : 0n);
  const y2 = mod(x * x * x + 7n);
  let y = powmod(y2, (P + 1n) / 4n, P);
  if (mod(y * y) !== y2) return null;
  if ((y & 1n) !== BigInt(recovery & 1)) y = P - y;
  const z = fromBuf(hash), ri = inv(r, N);
  const pt = addAffine(mul(mod(s * ri, N), [x, y]), mul(mod(-z * ri, N), G));
  return pt ? checksum(pubToAddress(pt)) : null;
}

// personal_sign / eth_sign message hash and verification
function hashMessage(text) {
  const m = Buffer.from(text, "utf8");
  return keccak256(Buffer.concat([Buffer.from("\x19Ethereum Signed Message:\n" + m.length, "utf8"), m]));
}
function verifyMessage(text, sigHex) {
  const b = toBuf(sigHex);
  if (b.length !== 65) return null;
  let v = b[64]; if (v >= 27) v -= 27;
  if (v > 1) return null;
  return recover(hashMessage(text), fromBuf(b.subarray(0, 32)), fromBuf(b.subarray(32, 64)), v);
}

// ─── RLP and transactions ───
function rlp(x) {
  if (Array.isArray(x)) {
    const body = Buffer.concat(x.map(rlp));
    return Buffer.concat([lenPrefix(body.length, 0xc0), body]);
  }
  const b = Buffer.isBuffer(x) ? x : intBuf(x);
  if (b.length === 1 && b[0] < 0x80) return b;
  return Buffer.concat([lenPrefix(b.length, 0x80), b]);
}
function lenPrefix(len, base) {
  if (len < 56) return Buffer.from([base + len]);
  const l = intBuf(BigInt(len));
  return Buffer.concat([Buffer.from([base + 55 + l.length]), l]);
}
function intBuf(n) {
  n = BigInt(n);
  if (n === 0n) return Buffer.alloc(0);
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  return Buffer.from(h, "hex");
}
// Legacy EIP-155 transaction, signed and serialised.
function signTx({ nonce, gasPrice, gas, to, value = 0n, data = "0x", chainId }, privHex) {
  const fields = [intBuf(nonce), intBuf(gasPrice), intBuf(gas), toBuf(to), intBuf(value), data === "0x" ? Buffer.alloc(0) : toBuf(data)];
  const hash = keccak256(rlp([...fields, intBuf(chainId), Buffer.alloc(0), Buffer.alloc(0)]));
  const { r, s, recovery } = sign(hash, privHex);
  const v = BigInt(chainId) * 2n + 35n + BigInt(recovery);
  const raw = rlp([...fields, intBuf(v), intBuf(r), intBuf(s)]);
  return { raw: hex(raw), hash: hex(keccak256(raw)) };
}

// ─── JSON-RPC ───
async function rpc(url, method, params) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "RPC error");
  return j.result;
}

module.exports = { keccak256, privToAddress, checksum, sign, recover, hashMessage, verifyMessage, rlp, signTx, rpc, hex, toBuf, fromBuf, mul, G, N };
