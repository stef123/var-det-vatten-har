/**
 * mesh-worker.js — Hämtar en (stor) binär STL-fil i strömmar och förenklar den
 * medan den laddas, så att varken minnet eller grafiken i en telefon tar slut.
 *
 * Metod: adaptiv rutnätsförenkling (vertex clustering). Varje hörn läggs i en
 * kub i ett rutnät; alla hörn i samma kub slås ihop till sin medelpunkt.
 * Trianglar vars tre hörn hamnar i olika kuber behålls (dubbletter tas bort).
 * Blir det för många kuber görs rutnätet grövre (×2) och det som redan lästs
 * slås ihop igen. Resultatet blir en jämnt förenklad yta; fina detaljer under
 * kubstorleken försvinner (det redovisas i visaren).
 *
 * Till sist vrids modellen så att den största utbredningen pekar uppåt och den
 * minsta (stenens tjocklek, eller hällens normal) pekar mot betraktaren (PCA).
 *
 * In:  { url, targetTris }
 * Ut:  { type:'progress', loaded, total, tris } … { type:'done', positions,
 *        normals, index, stats } eller { type:'error', message }
 */

const KEY_OFF = 65536;
const KEY_MUL = 131072;

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = (e) => {
    const { url, targetTris = 400000 } = e.data || {};
    const post = (m, t) => self.postMessage(m, t || []);
    run(url, targetTris, post).catch((err) => post({ type: 'error', message: String((err && err.message) || err) }));
  };
}

const SK = [0, 0, 0];
function sort3(x, y, z) {
  let t;
  if (x > y) { t = x; x = y; y = t; }
  if (y > z) { t = y; y = z; z = t; }
  if (x > y) { t = x; x = y; y = t; }
  SK[0] = x; SK[1] = y; SK[2] = z;
  return SK;
}
function hash3(x, y, z) {
  return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
}

class Clusterer {
  constructor(targetTris) {
    this.maxCells = Math.max(20000, Math.round(targetTris * 0.55));
    this.size = 0; // kubstorlek, sätts från de första trianglarna
    this.cells = new Map();
    this.n = 0;
    this.sum = new Float64Array(3 * 65536);
    this.cnt = new Float64Array(65536);
    this.tri = new Uint32Array(3 * 131072);
    this.nt = 0;
    this.initSet(262144);
    this.read = 0;
  }

  initSet(cap) {
    this.cap = cap;
    this.slots = new Int32Array(cap).fill(-1);
  }

  cellOf(x, y, z) {
    const s = this.size;
    const kx = Math.floor(x / s) + KEY_OFF;
    const ky = Math.floor(y / s) + KEY_OFF;
    const kz = Math.floor(z / s) + KEY_OFF;
    if (kx < 0 || ky < 0 || kz < 0 || kx >= KEY_MUL || ky >= KEY_MUL || kz >= KEY_MUL) return -2;
    const key = (kx * KEY_MUL + ky) * KEY_MUL + kz;
    let i = this.cells.get(key);
    if (i === undefined) {
      i = this.n++;
      if (i >= this.cnt.length) this.growCells();
      this.cells.set(key, i);
    }
    this.sum[3 * i] += x;
    this.sum[3 * i + 1] += y;
    this.sum[3 * i + 2] += z;
    this.cnt[i] += 1;
    return i;
  }

  growCells() {
    const c = new Float64Array(this.cnt.length * 2);
    c.set(this.cnt);
    this.cnt = c;
    const s = new Float64Array(this.sum.length * 2);
    s.set(this.sum);
    this.sum = s;
  }

  addTri(a, b, c) {
    if (a === b || b === c || a === c) return;
    // jämför sorterat (samma triangel = samma tre kuber), men spara i ursprunglig
    // ordning så att triangelns framsida (och normalen) behålls
    sort3(a, b, c);
    const k0 = SK[0], k1 = SK[1], k2 = SK[2];
    if (this.nt * 2 >= this.cap) this.rehash(this.cap * 2);
    const mask = this.cap - 1;
    let h = hash3(k0, k1, k2) & mask;
    const T = this.tri;
    for (;;) {
      const s = this.slots[h];
      if (s < 0) break;
      const q = sort3(T[3 * s], T[3 * s + 1], T[3 * s + 2]);
      if (q[0] === k0 && q[1] === k1 && q[2] === k2) return; // dubblett
      h = (h + 1) & mask;
    }
    if (3 * (this.nt + 1) > T.length) {
      const nt = new Uint32Array(T.length * 2);
      nt.set(T);
      this.tri = nt;
    }
    this.tri[3 * this.nt] = a;
    this.tri[3 * this.nt + 1] = b;
    this.tri[3 * this.nt + 2] = c;
    this.slots[h] = this.nt++;
  }

  rehash(cap) {
    const T = this.tri;
    const n = this.nt;
    this.initSet(cap);
    const mask = cap - 1;
    for (let i = 0; i < n; i++) {
      const k = sort3(T[3 * i], T[3 * i + 1], T[3 * i + 2]);
      let h = hash3(k[0], k[1], k[2]) & mask;
      while (this.slots[h] >= 0) h = (h + 1) & mask;
      this.slots[h] = i;
    }
  }

  /** Gör rutnätet grövre och slå ihop allt som redan lästs. */
  coarsen() {
    const oldN = this.n;
    const oldSum = this.sum;
    const oldCnt = this.cnt;
    const oldTri = this.tri.slice(0, 3 * this.nt);
    const oldNt = this.nt;
    this.size *= 2;
    this.cells = new Map();
    this.n = 0;
    this.sum = new Float64Array(oldSum.length);
    this.cnt = new Float64Array(oldCnt.length);
    const map = new Int32Array(oldN);
    for (let i = 0; i < oldN; i++) {
      const c = oldCnt[i];
      const j = this.cellOf(oldSum[3 * i] / c, oldSum[3 * i + 1] / c, oldSum[3 * i + 2] / c);
      // cellOf lade till en medelpunkt; ersätt med full vikt
      this.sum[3 * j] += oldSum[3 * i] - oldSum[3 * i] / c;
      this.sum[3 * j + 1] += oldSum[3 * i + 1] - oldSum[3 * i + 1] / c;
      this.sum[3 * j + 2] += oldSum[3 * i + 2] - oldSum[3 * i + 2] / c;
      this.cnt[j] += c - 1;
      map[i] = j;
    }
    this.nt = 0;
    this.tri = new Uint32Array(Math.max(3 * 131072, oldTri.length));
    this.initSet(this.cap);
    for (let i = 0; i < oldNt; i++) this.addTri(map[oldTri[3 * i]], map[oldTri[3 * i + 1]], map[oldTri[3 * i + 2]]);
  }

  push(f, o) {
    // f: Float32-läsare (DataView), o: offset till triangelns första hörn
    const ax = f.getFloat32(o, true), ay = f.getFloat32(o + 4, true), az = f.getFloat32(o + 8, true);
    const bx = f.getFloat32(o + 12, true), by = f.getFloat32(o + 16, true), bz = f.getFloat32(o + 20, true);
    const cx = f.getFloat32(o + 24, true), cy = f.getFloat32(o + 28, true), cz = f.getFloat32(o + 32, true);
    if (!(Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz))) return;
    if (!this.size) this.calib.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    else this.addVerts(ax, ay, az, bx, by, bz, cx, cy, cz);
  }

  addVerts(ax, ay, az, bx, by, bz, cx, cy, cz) {
    let a = this.cellOf(ax, ay, az);
    let b = this.cellOf(bx, by, bz);
    let c = this.cellOf(cx, cy, cz);
    while (a === -2 || b === -2 || c === -2) {
      this.coarsen();
      a = this.cellOf(ax, ay, az);
      b = this.cellOf(bx, by, bz);
      c = this.cellOf(cx, cy, cz);
    }
    this.addTri(a, b, c);
    this.read++;
    if (this.n > this.maxCells) this.coarsen();
  }

  /** Startstorlek: kanten i de första trianglarna × 2, minst 1/4000 av deras utbredning. */
  calibrate() {
    const v = this.calib;
    let edge = 0, k = 0;
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 8 < v.length; i += 9) {
      edge += Math.hypot(v[i] - v[i + 3], v[i + 1] - v[i + 4], v[i + 2] - v[i + 5]);
      k++;
      for (let j = 0; j < 9; j++) {
        const d = j % 3;
        lo[d] = Math.min(lo[d], v[i + j]);
        hi[d] = Math.max(hi[d], v[i + j]);
      }
    }
    const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    this.size = Math.max((edge / Math.max(1, k)) * 2, ext / 4000, 1e-6);
    const pending = this.calib;
    this.calib = null;
    for (let i = 0; i + 8 < pending.length; i += 9) this.addVerts(...pending.slice(i, i + 9));
  }

  /** Bygg utdata: positioner (centrerade och vridna), normaler, index. */
  finish() {
    const used = new Int32Array(this.n).fill(-1);
    let nv = 0;
    for (let i = 0; i < 3 * this.nt; i++) {
      const c = this.tri[i];
      if (used[c] < 0) used[c] = nv++;
    }
    const P = new Float64Array(3 * nv);
    for (let i = 0; i < this.n; i++) {
      const j = used[i];
      if (j < 0) continue;
      const c = this.cnt[i];
      P[3 * j] = this.sum[3 * i] / c;
      P[3 * j + 1] = this.sum[3 * i + 1] / c;
      P[3 * j + 2] = this.sum[3 * i + 2] / c;
    }
    const index = new Uint32Array(3 * this.nt);
    for (let i = 0; i < 3 * this.nt; i++) index[i] = used[this.tri[i]];
    taubin(P, index, nv, 3);
    const { positions, scale } = alignPCA(P, nv);
    let normals = vertexNormals(positions, index);
    const clean = dropFolds(positions, index, normals);
    if (clean !== index) normals = vertexNormals(positions, clean);
    // PCA ger axlarna men inte tecknet: vänd så att ytans framsida vetter mot betraktaren (+z)
    let nz = 0;
    for (let i = 2; i < normals.length; i += 3) nz += normals[i];
    if (nz < 0) {
      for (let i = 0; i < positions.length; i += 3) {
        positions[i] = -positions[i]; positions[i + 2] = -positions[i + 2];
        normals[i] = -normals[i]; normals[i + 2] = -normals[i + 2];
      }
    }
    return { positions, normals, index: clean, cellMm: this.size, scale };
  }
}

/**
 * Taubin-utjämning: tar bort rutnätets "våffelmönster" efter förenklingen utan
 * att ytan krymper (växlar mellan att dra ihop, λ, och trycka ut, μ).
 */
export function taubin(P, I, nv, iters = 3, lambda = 0.5, mu = -0.53) {
  const sum = new Float64Array(3 * nv);
  const deg = new Float64Array(nv);
  const pass = (f) => {
    sum.fill(0);
    deg.fill(0);
    for (let t = 0; t < I.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = I[t + e], b = I[t + ((e + 1) % 3)];
        sum[3 * a] += P[3 * b]; sum[3 * a + 1] += P[3 * b + 1]; sum[3 * a + 2] += P[3 * b + 2]; deg[a]++;
        sum[3 * b] += P[3 * a]; sum[3 * b + 1] += P[3 * a + 1]; sum[3 * b + 2] += P[3 * a + 2]; deg[b]++;
      }
    }
    for (let i = 0; i < nv; i++) {
      const d = deg[i];
      if (!d) continue;
      for (let k = 0; k < 3; k++) P[3 * i + k] += f * (sum[3 * i + k] / d - P[3 * i + k]);
    }
  };
  for (let n = 0; n < iters; n++) { pass(lambda); pass(mu); }
}

/** Centrera och vrid: största axel → y (upp), minsta → z (mot kameran). Skala till ca 2 enheter hög. */
export function alignPCA(P, nv) {
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < nv; i++) { mx += P[3 * i]; my += P[3 * i + 1]; mz += P[3 * i + 2]; }
  mx /= nv; my /= nv; mz /= nv;
  const C = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  const step = Math.max(1, Math.floor(nv / 200000));
  for (let i = 0; i < nv; i += step) {
    const x = P[3 * i] - mx, y = P[3 * i + 1] - my, z = P[3 * i + 2] - mz;
    C[0] += x * x; C[1] += x * y; C[2] += x * z; C[3] += y * y; C[4] += y * z; C[5] += z * z;
  }
  const E = jacobi3([[C[0], C[1], C[2]], [C[1], C[3], C[4]], [C[2], C[4], C[5]]]);
  // egenvektorer sorterade: störst → y, mellan → x, minst → z
  const order = [0, 1, 2].sort((a, b) => E.values[b] - E.values[a]);
  const ey = E.vectors[order[0]], ex = E.vectors[order[1]];
  const ez = [ex[1] * ey[2] - ex[2] * ey[1], ex[2] * ey[0] - ex[0] * ey[2], ex[0] * ey[1] - ex[1] * ey[0]];
  const out = new Float32Array(3 * nv);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = P[3 * i] - mx, y = P[3 * i + 1] - my, z = P[3 * i + 2] - mz;
    const u = x * ex[0] + y * ex[1] + z * ex[2];
    const v = x * ey[0] + y * ey[1] + z * ey[2];
    const w = x * ez[0] + y * ez[1] + z * ez[2];
    out[3 * i] = u; out[3 * i + 1] = v; out[3 * i + 2] = w;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const scale = 2 / Math.max(1e-9, hi - lo);
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return { positions: out, scale };
}

/** Egenvärden/egenvektorer för en symmetrisk 3×3-matris (Jacobi). */
export function jacobi3(A) {
  const a = A.map((r) => r.slice());
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-20) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((j) => [V[0][j], V[1][j], V[2][j]]) };
}

/** Rätta "veck": trianglar som efter förenklingen vänt baksidan utåt vänds tillbaka. */
export function dropFolds(P, I, N) {
  const keep = new Uint32Array(I.length);
  let k = 0, flips = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = N[a] + N[b] + N[c], my = N[a + 1] + N[b + 1] + N[c + 1], mz = N[a + 2] + N[b + 2] + N[c + 2];
    if (nx * mx + ny * my + nz * mz < 0) { keep[k++] = I[t]; keep[k++] = I[t + 2]; keep[k++] = I[t + 1]; flips++; continue; }
    keep[k++] = I[t]; keep[k++] = I[t + 1]; keep[k++] = I[t + 2];
  }
  return flips ? keep : I;
}

export function vertexNormals(P, I) {
  const N = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
    N[i] /= l; N[i + 1] /= l; N[i + 2] /= l;
  }
  return N;
}

/** Läs en binär STL ur en ström av bitar (Uint8Array). */
export function stlReader(targetTris) {
  const cl = new Clusterer(targetTris);
  cl.calib = [];
  let head = new Uint8Array(84), headN = 0, count = -1, done = 0;
  let carry = new Uint8Array(50), carryN = 0;
  const CALIB = 20000;
  return {
    get count() { return count; },
    get done() { return done; },
    feed(chunk) {
      let p = 0;
      if (count < 0) {
        const need = Math.min(84 - headN, chunk.length);
        head.set(chunk.subarray(0, need), headN);
        headN += need;
        p = need;
        if (headN < 84) return;
        count = new DataView(head.buffer).getUint32(80, true);
      }
      if (carryN) {
        const need = Math.min(50 - carryN, chunk.length - p);
        carry.set(chunk.subarray(p, p + need), carryN);
        carryN += need;
        p += need;
        if (carryN < 50) return;
        this.tri(new DataView(carry.buffer), 0);
        carryN = 0;
      }
      const dv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (p + 50 <= chunk.length) {
        this.tri(dv, p);
        p += 50;
      }
      if (p < chunk.length) {
        carry.set(chunk.subarray(p), 0);
        carryN = chunk.length - p;
      }
    },
    tri(dv, o) {
      if (done >= count) return;
      cl.push(dv, o + 12); // hoppa över normalen
      done++;
      if (!cl.size && cl.calib.length >= CALIB * 9) cl.calibrate();
    },
    finish() {
      if (!cl.size) cl.calibrate();
      const r = cl.finish();
      return { ...r, read: done, count, tris: r.index.length / 3, verts: r.positions.length / 3 };
    },
  };
}

/**
 * Hämta och förenkla. post(meddelande, överför) får samma meddelanden som
 * tråden skickar; exporteras så att visaren kan köra samma kod direkt i sidan
 * om webbläsaren inte kan starta en bakgrundstråd.
 */
export async function run(url, targetTris, post, { yieldEvery = 0 } = {}) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Kunde inte hämta filen (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const stl = stlReader(targetTris);
  let loaded = 0, last = 0, checked = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!checked && loaded + value.length >= 84) {
      // ASCII-STL börjar med "solid" och har inte rätt storlek för binärt format
      const first = new TextDecoder().decode(value.subarray(0, Math.min(value.length, 300)));
      checked = true;
      if (/^\s*solid[\s\S]*facet/i.test(first) && loaded === 0) {
        reader.cancel();
        throw new Error('Filen är i textformat (ASCII-STL), som visaren inte läser.');
      }
    }
    stl.feed(value);
    loaded += value.length;
    if (yieldEvery) await new Promise((r) => setTimeout(r, 0)); // låt sidan rita mellan bitarna
    const now = Date.now();
    if (now - last > 200) {
      last = now;
      post({ type: 'progress', loaded, total, tris: stl.done, count: stl.count });
    }
  }
  if (stl.count > 0 && total && total !== 84 + 50 * stl.count) {
    // storleken stämmer inte med binärt format – troligen trasig eller annan sorts fil
    if (stl.done < stl.count * 0.9) throw new Error('Filen kunde inte läsas som binär STL.');
  }
  post({ type: 'progress', loaded, total, tris: stl.done, count: stl.count, simplifying: true });
  const r = stl.finish();
  post({ type: 'done', positions: r.positions, normals: r.normals, index: r.index,
    stats: { read: r.read, tris: r.tris, verts: r.verts, cell: r.cellMm, bytes: loaded, scale: r.scale } },
  [r.positions.buffer, r.normals.buffer, r.index.buffer]);
}
