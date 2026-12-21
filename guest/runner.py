"""Odgra test runner.

Lives inside the guest and is already running when a world is forked, so a test
starts without paying for a Python start. Requests arrive on /odgra/in, answers
leave on /odgra/out, and every test runs in its own forked process.
"""

import os, sys, io, time, json, runpy, traceback, linecache, tokenize, ast, re, select, signal, resource, types, inspect
import collections, itertools, functools, math, random, heapq, bisect, datetime, string, dataclasses, typing, statistics, operator, copy, unittest

from odgra_storm import storm

B = "/odgra/"
sys.dont_write_bytecode = True
sys.path.insert(0, "/work")


def shim():
    """The small part of pytest people use most: raises, approx, mark.parametrize."""
    m = types.ModuleType("pytest")

    class raises:
        def __init__(s, exc, match=None):
            s.e, s.m, s.value = exc, match, None

        def __enter__(s):
            return s

        def __exit__(s, t, v, tb):
            if t is None:
                raise AssertionError(f"DID NOT RAISE {s.e}")
            if not issubclass(t, s.e):
                return False
            s.value = v
            if s.m and not re.search(s.m, str(v)):
                raise AssertionError(f"{str(v)!r} does not match {s.m!r}")
            return True

    class approx:
        def __init__(s, v, rel=1e-6, abs=1e-12):
            s.v, s.r, s.a = v, rel, abs

        def __eq__(s, o):
            if isinstance(s.v, (list, tuple)):
                return len(s.v) == len(o) and all(approx(x, s.r, s.a) == y for x, y in zip(s.v, o))
            return math.isclose(o, s.v, rel_tol=s.r, abs_tol=s.a)

        def __repr__(s):
            return f"approx({s.v!r})"

    class mark:
        @staticmethod
        def parametrize(names, values):
            n = [x.strip() for x in names.split(",")] if isinstance(names, str) else list(names)

            def deco(f):
                f.odgra_params = [dict(zip(n, v if len(n) > 1 else (v,))) for v in values]
                return f

            return deco

    m.raises, m.approx, m.mark = raises, approx, mark
    sys.modules["pytest"] = m


def err():
    t, v, tb = sys.exc_info()
    while tb and "/work/" not in tb.tb_frame.f_code.co_filename:
        tb = tb.tb_next
    return "".join(traceback.format_exception(t, v, tb))[-1800:]


def tail(p):
    try:
        with open(p, errors="replace") as f:
            return f.read()[-1200:]
    except OSError:
        return ""


def oom(n):
    try:
        with open("/proc/self/oom_score_adj", "w") as f:
            f.write(str(n))
    except OSError:
        pass


def trace_lines(test):
    """Record which source lines a test touches. Each line reports once, then goes quiet."""
    hit = collections.defaultdict(set)
    M = sys.monitoring
    D = M.DISABLE

    def on_line(code, n):
        f = code.co_filename
        if f.startswith("/work/") and f != test:
            hit[f[6:]].add(n)
        return D

    M.use_tool_id(5, "odgra")
    M.register_callback(5, M.events.LINE, on_line)
    M.restart_events()
    M.set_events(5, M.events.LINE)
    return hit


class TimeUp(BaseException):
    pass


def run_one(name, fn, limit, emit, test="", quick=False):
    """Run one test in a forked child. True when it passed."""
    r, w = os.pipe()
    t = time.monotonic()
    log = B + "log"
    open(log, "w").close()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        fd = os.open(log, os.O_WRONLY | os.O_APPEND)
        os.dup2(fd, 1)
        os.dup2(fd, 2)

        def on_alarm(*a):
            raise TimeUp(f"Timeout after {limit}s")

        signal.signal(signal.SIGALRM, on_alarm)
        signal.setitimer(signal.ITIMER_REAL, limit)
        hit = {} if quick else trace_lines(test)
        try:
            fn()
            m = {"ok": True}
        except BaseException:
            m = {"ok": False, "err": "" if quick else err()}
        signal.setitimer(signal.ITIMER_REAL, 0)
        if not quick:
            sys.monitoring.set_events(5, 0)
            m["lines"] = {k: sorted(v) for k, v in hit.items()}
        try:
            sys.stdout.flush()
        except BaseException:
            pass
        os.write(w, json.dumps(m).encode())
        os._exit(0)
    os.close(w)
    buf = b""
    expired = False
    while True:
        left = limit + 2 - (time.monotonic() - t)
        if left <= 0 or not select.select([r], [], [], left)[0]:
            expired = True
            break
        d = os.read(r, 65536)
        if not d:
            break
        buf += d
    if expired:
        os.kill(pid, signal.SIGKILL)
    os.close(r)
    os.waitpid(pid, 0)
    try:
        m = json.loads(buf)
    except ValueError:
        m = {
            "ok": False,
            "err": f"Timeout after {limit}s"
            if expired
            else "Process exited before the test finished",
        }
    emit({"name": name, "ms": round((time.monotonic() - t) * 1000), "out": tail(log), **m})
    return m["ok"]


def collect(w, req):
    def emit(o):
        os.write(w, json.dumps(o).encode() + b"\n")

    os.chdir("/work")
    p, limit = "/work/" + req["test"], req.get("timeout", 10)
    fd = os.open(B + "load", os.O_WRONLY | os.O_CREAT | os.O_TRUNC)
    os.dup2(fd, 1)
    os.dup2(fd, 2)
    try:
        ns = runpy.run_path(p, run_name="__odgra__")
    except BaseException:
        emit({"name": "load", "ok": False, "ms": 0, "out": tail(B + "load"), "err": err()})
        return
    tests = []
    for n, f in ns.items():
        if n.startswith("test") and inspect.isfunction(f):
            ps = getattr(f, "odgra_params", None)
            if ps is None:
                tests.append((n, f))
            else:
                tests += [(f"{n}[{i}]", functools.partial(f, **k)) for i, k in enumerate(ps)]
        elif inspect.isclass(f) and f.__module__ == "__odgra__":
            if issubclass(f, unittest.TestCase):
                tests += [
                    (f"{n}.{k}", f(k).debug) for k in unittest.defaultTestLoader.getTestCaseNames(f)
                ]
            elif n.startswith("Test"):
                tests += [
                    (f"{n}.{k}", (lambda f=f, k=k: getattr(f(), k)()))
                    for k in vars(f)
                    if k.startswith("test")
                ]
    if not tests:
        tests = [("script", lambda: runpy.run_path(p, run_name="__main__"))]
    failed, need = 0, req.get("need", 0)
    for n, f in tests[:200]:
        failed += not run_one(n, f, limit, emit, p, req.get("quick", False))
        if need and len(tests) - failed < need:
            break  # it can no longer beat its parent


def unload(prefix):
    """Forget user modules so the next version is imported fresh."""
    for k, m in list(sys.modules.items()):
        if (getattr(m, "__file__", None) or "").startswith(prefix):
            del sys.modules[k]


# ---- duel: find inputs on which two passing repairs disagree ----
def mutate(v, rnd, d=0):
    if isinstance(v, bool):
        return not v
    if isinstance(v, int):
        return rnd.choice([v + 1, v - 1, 0, 1, -v, v * 2, v - 0.5])
    if isinstance(v, float):
        return rnd.choice([v + 1, v - 0.5, 0.0, -v, v * 2])
    if isinstance(v, str):
        return rnd.choice([v + v[-1:], v[1:], v[:-1], "", v[::-1], v.upper()])
    if isinstance(v, (list, tuple)):
        a = list(v)
        was_sorted = False
        try:
            was_sorted = len(a) > 1 and a == sorted(a)
        except TypeError:
            pass
        k = rnd.randrange(4)
        if a and k == 0:
            a.pop(rnd.randrange(len(a)))
        elif a and k == 1:
            i = rnd.randrange(len(a))
            a[i] = mutate(a[i], rnd, d + 1)
        elif a and k == 2:
            a.insert(rnd.randrange(len(a) + 1), copy.deepcopy(rnd.choice(a)))
        elif a:
            a = a[: rnd.randrange(len(a) + 1)]
        if was_sorted:
            try:
                a.sort()
            except TypeError:
                pass
        return type(v)(a) if type(v) in (list, tuple) else a
    if isinstance(v, dict) and v:
        k = rnd.choice(list(v))
        o = dict(v)
        o[k] = mutate(o[k], rnd, d + 1)
        return o
    return v


def duel(w, req):
    origin, recorded = B + "v0", []
    limit = req.get("timeout", 2)
    dev = os.open("/dev/null", os.O_WRONLY)
    os.dup2(dev, 1)
    os.dup2(dev, 2)

    def write_files(dir, fs):
        for p, b in fs.items():
            os.makedirs(os.path.dirname(dir + "/" + p) or dir, exist_ok=True)
            with open(dir + "/" + p, "w") as f:
                f.write(b)

    def modules(fs):
        return [
            p[:-3].replace("/", ".")
            for p in fs
            if p.endswith(".py") and not p.endswith("__init__.py")
        ]

    def is_literal(x):
        try:
            t = repr(x)
            return len(t) < 400 and ast.literal_eval(t) == x
        except Exception:
            return False

    vs = req["variants"]
    for i, v in enumerate(vs):
        write_files(f"{B}v{i}", v["files"])
    write_files(origin + "t", req["test"])
    sys.path[0] = origin
    os.chdir(origin)

    def on_alarm(*a):
        raise TimeUp()

    signal.signal(signal.SIGALRM, on_alarm)
    for m in modules(vs[0]["files"]):  # wrap public functions to capture the real inputs tests use
        try:
            M = __import__(m, fromlist=["x"])
        except Exception:
            continue
        for n, f in list(vars(M).items()):
            if inspect.isfunction(f) and f.__module__ == m and n[0] != "_":

                def wrapper(*a, _f=f, _m=m, _n=n, **k):
                    if not k and is_literal(a):
                        recorded.append((_m, _n, copy.deepcopy(a)))
                    return _f(*a, **k)

                setattr(M, n, wrapper)
    for p in req["test"]:
        try:
            ns = runpy.run_path(origin + "t/" + p, run_name="__odgra__")
        except BaseException:
            continue
        for n, f in ns.items():
            if not n.startswith("test") and not inspect.isclass(f):
                continue
            fs = []
            if inspect.isfunction(f):
                fs = [functools.partial(f, **k) for k in getattr(f, "odgra_params", [{}])]
            elif (
                inspect.isclass(f)
                and f.__module__ == "__odgra__"
                and issubclass(f, unittest.TestCase)
            ):
                fs = [f(k).debug for k in unittest.defaultTestLoader.getTestCaseNames(f)]
            elif inspect.isclass(f) and f.__module__ == "__odgra__" and n.startswith("Test"):
                fs = [getattr(f(), k) for k in vars(f) if k.startswith("test")]
            for g in fs:
                signal.setitimer(signal.ITIMER_REAL, limit)
                try:
                    g()
                except BaseException:
                    pass
                signal.setitimer(signal.ITIMER_REAL, 0)
    rnd, inputs, known = random.Random(7), [], set()

    def add_input(m, n, a):
        k = (m, n, repr(a))
        if k not in known and len(k[2]) < 400:
            known.add(k)
            inputs.append((m, n, a))

    for x in recorded:
        add_input(*x)
    for _ in range(req.get("tries", 400)):
        if not recorded or len(inputs) >= 160:
            break
        m, n, a = rnd.choice(inputs)
        b = list(a)
        if not b:
            continue
        i = rnd.randrange(len(b))
        b[i] = mutate(b[i], rnd)
        seq = [x for x in b if isinstance(x, (list, tuple)) and x]
        if seq and rnd.random() < 0.4:  # reuse a list item as another argument
            for j, x in enumerate(b):
                e = rnd.choice(rnd.choice(seq))
                if type(x) is type(e):
                    b[j] = e
        add_input(m, n, tuple(b))
    results = []
    for i in range(len(vs)):
        r, q = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(r)
            unload(B + "v")
            sys.path[0] = f"{B}v{i}"
            os.chdir(sys.path[0])
            linecache.clearcache()
            sys.path_importer_cache.clear()
            o = []
            for m, n, a in inputs:
                signal.setitimer(signal.ITIMER_REAL, 0.4)
                try:
                    z = repr(getattr(__import__(m, fromlist=["x"]), n)(*copy.deepcopy(a)))[:300]
                except TimeUp:
                    z = "timeout"
                except BaseException as e:
                    z = "raises " + type(e).__name__
                signal.setitimer(signal.ITIMER_REAL, 0)
                o.append(z)
            with os.fdopen(q, "w") as f:
                json.dump(o, f)
            os._exit(0)
        os.close(q)
        with os.fdopen(r) as f:
            t = f.read()
        os.waitpid(pid, 0)
        results.append(json.loads(t) if t else None)
    ok = [i for i, h in enumerate(results) if h]
    splits = []
    for j, (m, n, a) in enumerate(inputs):
        g = {}
        for i in ok:
            g.setdefault(results[i][j], []).append(vs[i]["id"])
        if len(g) > 1:
            splits.append(
                {
                    "module": m,
                    "fn": n,
                    "args": repr(a),
                    "answers": [{"value": k, "nodes": v} for k, v in g.items()],
                }
            )

    # prefer short inputs whose answers are values rather than errors
    def repeats(t):
        x = re.findall(r"[\w.]+", t.split("]")[0])
        return len(x) != len(set(x))

    splits.sort(
        key=lambda b: (
            sum(x["value"].startswith(("raises", "timeout")) for x in b["answers"]),
            repeats(b["args"]),
            "." in b["args"],
            len(b["args"]),
        )
    )
    chosen, patterns = [], set()  # one question per way the variants split
    for b in splits:
        k = tuple(sorted(tuple(x["nodes"]) for x in b["answers"]))
        if k not in patterns:
            patterns.add(k)
            chosen.append(b)
    os.write(
        w,
        json.dumps(
            {"duel": {"inputs": len(inputs), "split": len(splits), "questions": chosen[:6]}}
        ).encode()
        + b"\n",
    )


# ---- arena: race code against versions written without seeing it ----
def nudge(v, rnd, neg, d=0):
    """A nearby value that still makes sense: same type, and same sign unless neg."""
    if isinstance(v, bool):
        return not v
    if isinstance(v, int):
        x = rnd.choice([v + 1, v - 1, 0, 1, v * 2, v + 10])
        return x if neg else abs(x)
    if isinstance(v, float):
        x = rnd.choice([v + 1, v - 0.5, 0.0, v * 2, v / 4])
        return x if neg else abs(x)
    if isinstance(v, str):
        if not v:
            return v
        i = rnd.randrange(len(v))
        return rnd.choice(
            [
                v[:i] + v[i + 1 :],
                v[:i] + v[i] + v[i:],
                "",
                v.upper(),
                v.lower(),
                v + " " + v,
                " " + v,
                v[:i],
            ]
        )
    if isinstance(v, (list, tuple)):
        a = list(v)
        k = rnd.randrange(6)
        if not a:
            return v
        if k == 0:
            a.pop(rnd.randrange(len(a)))
        elif k == 1:
            i = rnd.randrange(len(a))
            a[i] = nudge(a[i], rnd, neg, d + 1)
        elif k == 2:
            a.insert(rnd.randrange(len(a) + 1), copy.deepcopy(rnd.choice(a)))
        elif k == 3:
            rnd.shuffle(a)
        elif k == 4 and not d:
            a = []
        else:
            a = a[:1]
        return type(v)(a)
    if isinstance(v, dict) and v:
        k = rnd.choice(list(v))
        o = dict(v)
        if rnd.random() < 0.2 and not d:
            o.pop(k)
        else:
            o[k] = nudge(o[k], rnd, neg, d + 1)
        return o
    return v


def canonical(v, d=0):
    """Text used to compare answers: 5 equals 5.0 and rounding noise is ignored."""
    if isinstance(v, bool) or v is None:
        return repr(v)
    if isinstance(v, (int, float)):
        return "%.9g" % v if abs(v) < 1e15 else repr(v)
    if d > 6:
        return "..."
    if isinstance(v, (list, tuple, types.GeneratorType, collections.deque)):
        return "[" + ",".join(canonical(x, d + 1) for x in itertools.islice(v, 5000)) + "]"
    if isinstance(v, (set, frozenset)):
        return "{" + ",".join(sorted(canonical(x, d + 1) for x in v)) + "}"
    if isinstance(v, dict):
        return (
            "{"
            + ",".join(
                sorted(canonical(k, d + 1) + ":" + canonical(x, d + 1) for k, x in v.items())
            )
            + "}"
        )
    t = repr(v)
    return type(v).__name__ if " at 0x" in t else t


def has_negative(v):
    if isinstance(v, (int, float)):
        return v < 0
    if isinstance(v, dict):
        return any(map(has_negative, v.values()))
    return isinstance(v, (list, tuple)) and any(map(has_negative, v))


def is_sorted(x):
    try:
        return all(a <= b for a, b in zip(x, x[1:]))
    except TypeError:
        return False


def shape_of(vs, d=0):
    """Learn the shape of the example data: record length, type per position, order, keys."""
    s = {"t": {type(x) for x in vs}}
    q = [x for x in vs if isinstance(x, (list, tuple))]
    k = [x for x in vs if isinstance(x, dict)]
    if q:
        L = {len(x) for x in q}
        if len(L) == 1 and L != {0} and (len(q) > 1 and d or isinstance(q[0], tuple)):
            s["rec"] = [shape_of([x[i] for x in q], d + 1) for i in range(*L)]
        else:
            s["el"] = shape_of([y for x in q for y in x], d + 1)
        p = [x for x in q if len(x) > 1]
        s["sorted"] = len(p) > 1 and all(map(is_sorted, p))
    if len(k) > 1 and len({frozenset(x) for x in k}) == 1:
        s["keys"] = {n: shape_of([x[n] for x in k], d + 1) for n in k[0]}
    return s


def fits(v, s):
    if s["t"] and type(v) not in s["t"]:
        return False
    if isinstance(v, (list, tuple)):
        if "rec" in s:
            return (
                len(v) == len(s["rec"])
                and all(map(fits, v, s["rec"]))
                and (not s["sorted"] or is_sorted(v))
            )
        return (not s.get("sorted") or is_sorted(v)) and (
            "el" not in s or all(fits(x, s["el"]) for x in v)
        )
    return (
        not isinstance(v, dict)
        or "keys" not in s
        or v.keys() == s["keys"].keys()
        and all(fits(v[n], p) for n, p in s["keys"].items())
    )


def arena(w, req):
    dev = os.open("/dev/null", os.O_WRONLY)
    os.dup2(dev, 1)
    os.dup2(dev, 2)
    vs, rnd, inputs, known = req["variants"], random.Random(7), [], set()
    unusable = []
    for i, v in enumerate(vs):
        for p, b in v["files"].items():
            f = f"{B}v{i}/{p}"
            os.makedirs(os.path.dirname(f), exist_ok=True)
            with open(f, "w") as h:
                h.write(b)

    def add_input(m, n, a, given):
        k = (m, n, repr(a))
        if k not in known and len(k[2]) < 600:
            known.add(k)
            inputs.append((m, n, a, given))

    for c in req["calls"]:
        try:
            a = ast.literal_eval(c["args"])
            add_input(c["module"], c["fn"], a if isinstance(a, tuple) else (a,), True)
        except Exception as e:
            unusable.append(f"{c['fn']}{c['args']}"[:120])
    given = list(inputs)
    neg = {k: any(has_negative(x[2]) for x in given if x[:2] == k) for k in {x[:2] for x in given}}
    shapes = {
        k: [
            shape_of([x[2][i] for x in given if x[:2] == k and len(x[2]) > i])
            for i in range(max(len(x[2]) for x in given if x[:2] == k))
        ]
        for k in neg
    }
    for _ in range(8000):
        if not given or len(inputs) >= req.get("max", 260):
            break
        m, n, a, _b = rnd.choice(given if rnd.random() < 0.6 else inputs)
        b = list(a)
        if not b:
            continue
        i = rnd.randrange(len(b))
        others = [x[2] for x in given if x[:2] == (m, n) and len(x[2]) == len(b)]
        if len(b) > 1 and rnd.random() < 0.35:
            b[i] = copy.deepcopy(rnd.choice(others)[i])
        else:
            b[i] = nudge(b[i], rnd, neg[m, n])
        if all(map(fits, b, shapes[m, n])):
            add_input(m, n, tuple(b), False)

    def enlarge(a):
        """The same kind of input, much longer, for the speed race."""
        o = []
        grown = False
        for x in a:
            if isinstance(x, list) and x:
                x = [
                    copy.deepcopy(x[i % len(x)])
                    if not isinstance(x[i % len(x)], (int, float))
                    or isinstance(x[i % len(x)], bool)
                    else x[i % len(x)] + i
                    for i in range(1500)
                ]
                grown = True
            elif isinstance(x, str) and len(x) > 1:
                x = ((x + " ") * (3000 // len(x) + 1))[:3000]
                grown = True
            o.append(x)
        return tuple(o) if grown else None

    results = []
    for i in range(len(vs)):
        r, q = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(r)
            unload(B + "v")
            sys.path[0] = f"{B}v{i}"
            os.chdir(sys.path[0])
            linecache.clearcache()
            sys.path_importer_cache.clear()
            sys.setrecursionlimit(2500)
            o = {"a": [], "unstable": [], "mutated": [], "timings": {}, "err": None}

            def on_alarm(*a):
                raise TimeUp()

            signal.signal(signal.SIGALRM, on_alarm)
            stalls = [0]

            def attempt(m, n, a, t=0.5):
                if stalls[0] > 6:
                    return "timeout", "timeout"
                signal.setitimer(signal.ITIMER_REAL, t)
                try:
                    z = getattr(__import__(m, fromlist=["x"]), n)(*a)
                    if isinstance(z, types.GeneratorType):
                        z = list(itertools.islice(z, 5000))
                    return repr(z)[:300], canonical(z)[:4000]
                except TimeUp:
                    stalls[0] += 1
                    return "timeout", "timeout"
                except BaseException as e:
                    return f"raises {type(e).__name__}: {str(e)[:100]}", "raises " + type(
                        e
                    ).__name__
                finally:
                    signal.setitimer(signal.ITIMER_REAL, 0)

            try:
                for m in {x[0] for x in inputs}:
                    __import__(m)
            except BaseException as e:
                o["err"] = f"{type(e).__name__}: {str(e)[:200]}"
            if not o["err"]:
                for j, (m, n, a, _b) in enumerate(inputs):
                    c = copy.deepcopy(a)
                    o["a"].append(attempt(m, n, c))
                    if repr(c) != repr(a) and not o["a"][-1][1].startswith(("raises", "timeout")):
                        o["mutated"].append(j)
                # again in reverse: an answer must not depend on earlier calls
                for j in reversed(range(len(inputs))):
                    m, n, a, _b = inputs[j]
                    z = attempt(m, n, copy.deepcopy(a))
                    if z[1] != o["a"][j][1] and "timeout" not in (z[1], o["a"][j][1]):
                        o["unstable"].append([j, z[0]])
                for m, n, a, _b in given:
                    x = enlarge(a)
                    if x is None or f"{m}.{n}" in o["timings"]:
                        continue
                    t = []
                    stalls[0] = 0
                    for _ in range(3):
                        c = copy.deepcopy(x)
                        s = time.perf_counter()
                        z = attempt(m, n, c, 4)
                        t.append(time.perf_counter() - s)
                        if t[-1] > 0.5:
                            break
                    o["timings"][f"{m}.{n}"] = (
                        None if z[1].startswith("raises") else round(min(t) * 1000, 2)
                    )
            with os.fdopen(q, "w") as f:
                json.dump(o, f)
            os._exit(0)
        os.close(q)
        with os.fdopen(r) as f:
            t = f.read()
        os.waitpid(pid, 0)
        results.append(
            json.loads(t)
            if t
            else {"a": [], "unstable": [], "mutated": [], "timings": {}, "err": "process died"}
        )
    os.write(
        w,
        json.dumps(
            {
                "arena": {
                    "inputs": [[m, n, repr(a), g] for m, n, a, g in inputs],
                    "bad": unusable,
                    "results": [{"id": v["id"], **h} for v, h in zip(vs, results)],
                }
            }
        ).encode()
        + b"\n",
    )


def screen(w, req):
    """Try many variants inside one world, without a round trip to the host for each."""
    for v in req["batch"]:
        for p, b in v["files"].items():
            with open("/work/" + p, "w") as f:
                f.write(b)
        r, q = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(r)
            collect(q, req)
            os._exit(0)
        os.close(q)
        with os.fdopen(r) as f:
            ls = [json.loads(x) for x in f.read().splitlines()]
        os.waitpid(pid, 0)
        os.write(
            w,
            json.dumps(
                {"id": v["id"], "passed": sum(x["ok"] for x in ls), "total": len(ls)}
            ).encode()
            + b"\n",
        )
    for p, b in req["restore"].items():
        with open("/work/" + p, "w") as f:
            f.write(b)


def weather(w, req):
    os.write(w, json.dumps({"storm": storm(req)}).encode() + b"\n")


def serve():
    """Answer one request, bounded in time and memory."""
    with open(B + "req") as f:
        req = json.load(f)
    r, w = os.pipe()
    t = time.monotonic()
    total = req.get("total", 40)
    pid = os.fork()
    if pid == 0:
        try:
            os.close(r)
            os.setsid()
            oom(900)
            resource.setrlimit(resource.RLIMIT_AS, (96 << 20, 96 << 20))
            (
                screen
                if "batch" in req
                else arena
                if "calls" in req
                else weather
                if "storm" in req
                else duel
                if "variants" in req
                else collect
            )(w, req)
        finally:
            os._exit(0)
    os.close(w)
    buf = b""
    expired = False
    while True:
        left = total - (time.monotonic() - t)
        if left <= 0 or not select.select([r], [], [], left)[0]:
            expired = True
            break
        d = os.read(r, 65536)
        if not d:
            break
        buf += d
    os.close(r)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        pass
    os.waitpid(pid, 0)
    out = []
    for l in buf.splitlines():
        try:
            out.append(json.loads(l))
        except ValueError:
            pass
    return {"tests": out, "timeout": expired, "ms": round((time.monotonic() - t) * 1000)}


shim()
oom(-1000)
try:
    exec(compile("assert [1,2] == [2,1]", "/work/x.py", "exec"), {})
except AssertionError:
    err()
while True:
    with open(B + "in") as f:
        f.read()
    try:
        o = serve()
    except Exception:
        o = {"tests": [], "crash": traceback.format_exc()[-800:]}
    with open(B + "out", "w") as f:
        f.write(json.dumps(o) + "\n")
