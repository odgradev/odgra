// Connects the engine in the browser to the server: create a run, ask for ideas, broadcast, watch and replay.
const api = async (path, { token, ...o } = {}) => {
  const r = await fetch("/api" + path, {
    ...o,
    headers: {
      ...(o.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(j.error || "request failed"), { status: r.status });
  return j;
};
export const health = () => api("/health"),
  liveRuns = () => api("/live"),
  readRun = (id, after = 0) => api(`/runs/${id}?after=${after}`);
const sock = (id) =>
  new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/runs/${id}/live`,
  );
export async function host({ files, test, main, title, isPublic = false }) {
  const { id, token } = await api("/runs", {
    method: "POST",
    body: JSON.stringify({
      files,
      title,
      public: isPublic,
      ...(main ? { kind: "life", main } : { test }),
    }),
  });
  let q = [],
    n = 0,
    ws,
    ready = false,
    closed = false,
    wait = 500,
    idle = [];
  const flush = () => {
    if (ready)
      for (const m of q)
        if (!m.sent) {
          m.sent = true;
          ws.send(m.s);
        }
  };
  const open = () => {
    ws = sock(id);
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
    ws.onmessage = ({ data }) => {
      const d = JSON.parse(data);
      if (d.type === "ready") {
        wait = 500;
        q = q.filter((m) => m.n > d.last);
        for (const m of q) m.sent = false;
        ready = true;
        flush();
      }
      if (d.type === "ack") q = q.filter((m) => m.n > d.n);
      if (d.type === "full") q = [];
      if (!q.length) idle.splice(0).forEach((f) => f());
    };
    ws.onclose = () => {
      ready = false;
      if (!closed) setTimeout(open, (wait = Math.min(wait * 2, 15000)));
    };
  };
  open();
  return {
    id,
    token,
    send(event) {
      const m = { n: n++ };
      m.s = JSON.stringify({ type: "event", n: m.n, event });
      if (m.s.length > 90000)
        m.s = JSON.stringify({
          type: "event",
          n: m.n,
          event: {
            ...event,
            node: event.node && {
              ...event.node,
              tests: event.node.tests?.map(({ name, ok, ms }) => ({ name, ok, ms })),
              diff: {},
            },
            cut: true,
          },
        });
      q.push(m);
      flush();
    },
    // Resolves to all proposals. each(proposal) gets them one by one while the model is still writing.
    async propose(b, each = () => {}) {
      const r = await fetch(`/api/runs/${id}/ideas`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ ...b, stream: true }),
      });
      const fail = (o, status) => {
        throw Object.assign(Error(o.error || "request failed"), { status });
      };
      if (!r.ok) fail(await r.json().catch(() => ({})), r.status);
      const got = new Map(),
        add = (p) => {
          const k = JSON.stringify(p.files);
          if (got.has(k)) return;
          got.set(k, p);
          each(p);
        };
      let rest = "",
        end;
      for await (const c of r.body.pipeThrough(new TextDecoderStream())) {
        const lines = (rest + c).split("\n");
        rest = lines.pop();
        for (const l of lines) {
          const o = JSON.parse(l);
          if (o.idea) add(o.idea);
          else if (o.end) end = o.end;
          else if (!got.size) fail(o, o.status);
        }
      }
      if (!end && !got.size) fail({ error: "the connection was lost" }, 502);
      for (const p of end?.proposals || []) add(p);
      return Object.assign([...got.values()], { model: end?.model, provider: end?.provider });
    },
    remove: () => {
      closed = true;
      ws.close();
      return api("/runs/" + id, { method: "DELETE", token });
    },
    drop: () => ws.close(),
    settled: () => (q.length ? new Promise((r) => idle.push(r)) : Promise.resolve()),
    close() {
      closed = true;
      ws.close();
    },
  };
}
// Watch a run: history first, then live. Events missed while offline are fetched again.
export function watch(id, onEvent, onState = () => {}) {
  let last = 0,
    ws,
    closed = false,
    wait = 500,
    chain = Promise.resolve();
  const catchUp = () =>
    (chain = chain
      .then(async () => {
        for (;;) {
          const r = await readRun(id, last);
          for (const { seq, ...e } of r.events)
            if (seq > last) {
              last = seq;
              onEvent(e);
            }
          if (r.events.length < 1000) break;
        }
      })
      .catch((e) => onState("error: " + e.message)));
  const open = () => {
    ws = sock(id);
    ws.onopen = () => {
      wait = 500;
      onState("live");
      catchUp();
    };
    ws.onmessage = ({ data }) => {
      const d = JSON.parse(data);
      if (d.type !== "event") return;
      chain = chain.then(() => {
        if (d.seq === last + 1) {
          last = d.seq;
          onEvent(d.event);
        } else if (d.seq > last) return catchUp();
      });
    };
    ws.onclose = () => {
      onState("offline");
      if (!closed) setTimeout(open, (wait = Math.min(wait * 2, 15000)));
    };
  };
  open();
  return () => {
    closed = true;
    ws.close();
  };
}
