// Content-addressed snapshots: a checkpoint stores only the 4 KB pages that are not in the base snapshot.
const P = 4096,
  W = P / 4;
const layout = (u8) => {
  const h = new Int32Array(u8.buffer, u8.byteOffset, 4),
    info = h[3],
    start = (16 + info + 3) & ~3;
  const j = JSON.parse(new TextDecoder().decode(u8.slice(16, 16 + info)));
  return { start, bufs: j.buffer_infos };
};
const hash = (w, o) => {
  let a = 0x9e3779b9 | 0;
  for (let i = 0; i < W; i++) {
    a = Math.imul(a ^ w[o + i], 0x5bd1e995);
    a ^= a >>> 15;
  }
  return a;
};
// Open-addressing hash table in a SharedArrayBuffer, shared by all worlds.
export function indexBase(sab) {
  const u8 = new Uint8Array(sab),
    w = new Int32Array(sab, 0, sab.byteLength >> 2),
    { start, bufs } = layout(u8);
  const pos = [];
  for (const b of bufs)
    for (let o = 0; o + P <= b.length; o += P) pos.push((start + b.offset + o) >> 2);
  let n = 1024;
  while (n < pos.length * 2) n *= 2;
  const t = new SharedArrayBuffer(n * 8),
    T = new Int32Array(t).fill(-1);
  for (const p of pos) {
    const h = hash(w, p);
    let i = h & (n - 1);
    while (T[i * 2 + 1] !== -1) i = (i + 1) & (n - 1);
    T[i * 2] = h;
    T[i * 2 + 1] = p;
  }
  return { sab, index: t };
}
export function encode(state, base) {
  const u8 = new Uint8Array(state),
    w = new Int32Array(state, 0, state.byteLength >> 2),
    B = new Int32Array(base.sab, 0, base.sab.byteLength >> 2),
    T = new Int32Array(base.index),
    n = T.length / 2;
  const { start, bufs } = layout(u8),
    refs = [],
    own = [u8.slice(0, start)];
  let size = start;
  const keep = (a, b) => {
    if (b > a) {
      own.push(u8.slice(a, b));
      size += b - a;
    }
  };
  let last = start;
  for (const b of bufs)
    for (let o = 0; o + P <= b.length; o += P) {
      const at = start + b.offset + o,
        p = at >> 2,
        h = hash(w, p);
      let i = h & (n - 1),
        hit = -1;
      while (T[i * 2 + 1] !== -1) {
        if (T[i * 2] === h) {
          const q = T[i * 2 + 1];
          let k = 0;
          while (k < W && w[p + k] === B[q + k]) k++;
          if (k === W) {
            hit = q;
            break;
          }
        }
        i = (i + 1) & (n - 1);
      }
      if (hit >= 0) {
        keep(last, at);
        refs.push(p, hit);
        last = at + P;
      }
    }
  keep(last, u8.length);
  const out = new SharedArrayBuffer(size),
    O = new Uint8Array(out);
  let o = 0;
  for (const c of own) {
    O.set(c, o);
    o += c.length;
  }
  return { length: u8.length, refs: new Int32Array(refs), own: out };
}
export function decode(d, base) {
  const out = new Uint8Array(d.length),
    own = new Uint8Array(d.own),
    B = new Uint8Array(base.sab);
  let at = 0,
    o = 0;
  const copy = (to) => {
    out.set(own.subarray(o, o + to - at), at);
    o += to - at;
  };
  for (let i = 0; i < d.refs.length; i += 2) {
    const p = d.refs[i] * 4,
      q = d.refs[i + 1] * 4;
    copy(p);
    out.set(B.subarray(q, q + P), p);
    at = p + P;
  }
  copy(d.length);
  return out.buffer;
}
