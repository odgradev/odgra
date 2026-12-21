import { plan } from "./merge.js";
// Reading and changing /work of a world through its shell. Works the same in the emulator and on a laptop.
export const NAME =
  /^(?!\.{1,2}(\/|$))(?!.*\/\.{0,2}(\/|$))[^\x00-\x1f'"\\:*?<>|/][^\x00-\x1f'"\\:*?<>|]*$/;
const SKIP = "\\( -name .git -o -name __pycache__ \\) -prune -o",
  must = (r) => {
    if (r.code) throw Error(r.out.slice(-300) || "a command in the world failed");
    return r.out;
  },
  sh = (w, cmd, ms = 120000) => w.call("sh", { cmd: `(${cmd}\n)`, ms }),
  list = (w, fs) => w.call("put", { path: "/odgra/list", body: fs.map((f) => f + "\n").join("") });

// path -> key. The same key means the same content. On a laptop, copies of a disk keep the number and the
// change time of every file nobody touched, so big trees are compared without being read.
export async function scan(w, big) {
  const out = must(
    await sh(
      w,
      big
        ? `cd /work && find . ${SKIP} \\( -type f -o -type l \\) -printf '%i-%C@-%s %P\\n'`
        : `cd /work && find . ${SKIP} \\( -type f -o -type l \\) -print | sort | head -n 5000 | cut -c3- > /odgra/list; ${HASH}`,
    ),
  );
  return keys(out);
}
const HASH = `cd /work; while IFS= read -r f; do if [ -L "$f" ]; then echo "link-$(readlink "$f" | sha1sum | cut -c1-40) $f"; elif [ -x "$f" ]; then echo "$f" >&4; elif [ -f "$f" ]; then echo "$f" >&3; fi; done < /odgra/list 3> /odgra/plain 4> /odgra/programs; tr '\\n' '\\0' < /odgra/plain | xargs -0 -r sha1sum | sed 's/  / /'; tr '\\n' '\\0' < /odgra/programs | xargs -0 -r sha1sum | sed 's/  / /; s/^/x/'`;
const keys = (out) =>
  Object.fromEntries(
    out
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(l.indexOf(" ") + 1), l.slice(0, l.indexOf(" "))])
      .filter(([f]) => NAME.test(f)),
  );
export async function hash(w, fs) {
  if (!fs.length) return {};
  await list(w, fs);
  return keys(must(await sh(w, HASH)));
}
// Base64 of a file, undefined when it is missing, null when it is too large.
export async function bytes(w, f, limit = 300000) {
  if (!NAME.test(f)) throw Error(`bad file name ${f}`);
  const r = await sh(
    w,
    `cd /work; [ -f '${f}' ] || exit 3; [ $(wc -c < '${f}') -le ${limit} ] || exit 4; base64 '${f}'`,
  );
  if (r.code === 3) return undefined;
  if (r.code === 4) return null;
  return must(r).replace(/\s/g, "");
}
export function decode(b64) {
  if (typeof b64 !== "string") return b64;
  const s = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (s.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(s);
  } catch {
    return null;
  }
}
// Files as one packed string, with modes and links, and the reverse. Missing files are named in `gone`.
export async function pack(w, fs, limit) {
  if (!fs.length) return null;
  await list(w, fs);
  const r = await sh(
    w,
    `cd /work; : > /odgra/have; : > /odgra/gone; while IFS= read -r f; do if [ -e "$f" ] || [ -L "$f" ]; then echo "$f" >> /odgra/have; else echo "$f" >> /odgra/gone; fi; done < /odgra/list; tar -czf /odgra/pack -T /odgra/have || exit 1; [ $(wc -c < /odgra/pack) -le ${limit} ] || exit 4; base64 /odgra/pack`,
  );
  if (r.code === 4) throw Error("the two worlds differ by too much data to join them");
  const data = must(r).replace(/\s/g, ""),
    gone = (await sh(w, "cat /odgra/gone")).out.split("\n").filter(Boolean);
  return { data, gone };
}
export async function unpack(w, p) {
  if (!p) return;
  await w.call("put", { path: "/odgra/pack64", body: p.data });
  must(await sh(w, "base64 -d /odgra/pack64 | tar -xz -C /work -f -"));
  if (p.gone.length) {
    await list(w, p.gone);
    must(await sh(w, `cd /work; while IFS= read -r f; do rm -f "$f"; done < /odgra/list`));
  }
}

// Everything needed to join two worlds. visit(which, f) runs f in a throwaway copy of base, a or b.
export async function gather(visit, big) {
  const side = ["base", "a", "b"],
    each = async (f) =>
      Object.fromEntries(
        await Promise.all(side.map(async (s) => [s, await visit(s, (w) => f(w, s))])),
      );
  let K = await each((w) => scan(w, big));
  const differ = (K) =>
    [...new Set(side.flatMap((s) => Object.keys(K[s])))]
      .filter((f) => K.a[f] !== K.base[f] || K.b[f] !== K.base[f])
      .sort();
  let paths = differ(K);
  if (big) {
    K = await each((w) => hash(w, paths));
    paths = differ(K);
  }
  const both = paths.filter(
      (f) => K.a[f] !== K.base[f] && K.b[f] !== K.base[f] && K.a[f] !== K.b[f],
    ),
    texts = both.length
      ? await each(async (w, s) => {
          const o = {};
          for (const f of both)
            o[f] = K[s][f]?.startsWith("link-")
              ? null
              : decode(await bytes(w, f, big ? 4 << 20 : 300000));
          return o;
        })
      : null,
    p = plan(
      paths,
      (s, f) => K[s][f],
      (s, f) => texts[s][f],
    ),
    fromB = [...new Set([...p.take, ...p.clashes.filter((c) => !c.part).map((c) => c.file)])];
  return {
    ...p,
    changed: {
      a: paths.filter((f) => K.a[f] !== K.base[f]),
      b: paths.filter((f) => K.b[f] !== K.base[f]),
    },
    pack: async (fs) =>
      fs.length ? visit("b", (w) => pack(w, fs, big ? 64 << 20 : 1 << 20)) : null,
    fromB,
  };
}
// Turns a copy of world a into the joined world.
export async function apply(w, built, packed) {
  await unpack(w, packed);
  for (const [f, body] of Object.entries(built.files))
    await w.call("put", { path: "/work/" + f, body });
}
