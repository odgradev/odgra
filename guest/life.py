"""Odgra life: run a program that can stop at an error, get new code, and go on.

The program's syntax tree is instrumented so that every function call and every
loop iteration becomes a "unit" with a number, its tick. When a unit raises, the
program is held exactly there. The host may then snapshot the machine, plan
repairs, and either retry the failed unit in place or rewind to an earlier tick.
"""

import ast, os, sys, json, time, signal, traceback, types, functools, copy, hashlib, re, weakref, builtins
import importlib.machinery as mach

B, W = "/odgra/", "/work/"
FN = (ast.FunctionDef, ast.AsyncFunctionDef)
LOOP = (ast.For, ast.While)
SCOPE = FN + (ast.Lambda, ast.ClassDef)
N = 0
STOP = 0
PAUSE = False
LAST = 0.0
SEEN = 0
CUR, TREE, BODY, REG, STACK, STORES, REC, CACHE = {}, {}, {}, {}, [], {}, {}, {}
OLD = (int, float, str, bool, type(None), bytes, complex)


def ev(**o):
    s = json.dumps(o)
    fd = os.open("/dev/ttyS0", os.O_WRONLY | os.O_NOCTTY)
    d = b"\x01OG" + s.encode() + b"\x02\n"
    while d:
        d = d[os.write(fd, d) :]
    os.close(fd)


def ctl():
    with open(B + "lctl") as f:
        return json.loads(f.read())


def tail(n=1500):
    try:
        sys.stdout.flush()
    except Exception:
        pass
    try:
        with open(B + "prog.out", errors="replace") as f:
            return f.read()[-n:]
    except OSError:
        return ""


def rp(v, n=160):
    try:
        s = repr(v)
    except Exception:
        s = "<unprintable>"
    return s if len(s) <= n else s[:n] + "..."


# ---- numbering and instrumentation ----
def own(node, kinds):
    """Descendants of these kinds, without entering a nested scope."""
    for c in ast.iter_child_nodes(node):
        if isinstance(c, kinds):
            yield c
        if not isinstance(c, SCOPE):
            yield from own(c, kinds)


def is_gen(f):
    return isinstance(f, ast.AsyncFunctionDef) or any(
        True for _ in own(f, (ast.Yield, ast.YieldFrom))
    )


def number(tree, file):
    fns = {}

    def scope(node, q, active):
        for i, l in enumerate(sorted(own(node, LOOP), key=lambda x: (x.lineno, x.col_offset))):
            l.og = f"{file}:{q}#{i}" if active else None
        for c in own(node, FN + (ast.ClassDef,)):
            nq = (
                q + ("." if isinstance(node, ast.ClassDef) else ".<locals>.")
                if q != "<module>"
                else ""
            ) + c.name
            if isinstance(c, ast.ClassDef):
                scope(c, nq, False)
            else:
                c.og = f"{file}:{nq}"
                fns[c.og] = c
                scope(c, nq, not is_gen(c))

    tree.og = f"{file}:<module>"
    scope(tree, "<module>", True)
    return fns


def names(stmts, ctx):
    out = set()

    def go(n):
        if isinstance(n, ast.Name) and isinstance(n.ctx, ctx):
            out.add(n.id)
        if isinstance(n, SCOPE):
            if ctx is ast.Store or ctx == (ast.Store,):
                if hasattr(n, "name"):
                    out.add(n.name)
                return
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            out.update((a.asname or a.name).split(".")[0] for a in n.names)
        if isinstance(n, ast.ExceptHandler) and n.name:
            out.add(n.name)
        for c in ast.iter_child_nodes(n):
            go(c)

    for s in stmts:
        go(s)
    return out


def P(src):
    return ast.parse(src).body


class Flow(ast.NodeTransformer):
    """Rewrite break, continue and return that belong to this loop only."""

    def __init__(s, brk, cont, ret=None):
        s.b, s.c, s.r, s.d = brk, cont, ret, 0

    def visit_Break(s, n):
        return at(P(s.b), n) if not s.d else n

    def visit_Continue(s, n):
        return at(P(s.c), n) if not s.d else n

    def visit_Return(s, n):
        if not s.r:
            return n
        return ast.copy_location(
            ast.Return(ast.Tuple([ast.Constant(3), n.value or ast.Constant(None)], ast.Load())), n
        )

    def loop(s, n):
        s.d += 1
        n.body = many(s, n.body)
        s.d -= 1
        n.orelse = many(s, n.orelse)
        return n

    visit_For = visit_While = loop

    def skip(s, n):
        return n

    visit_FunctionDef = visit_AsyncFunctionDef = visit_Lambda = visit_ClassDef = skip


def many(t, ss):
    o = []
    for x in ss:
        r = t.visit(x)
        o += r if isinstance(r, list) else [r]
    return o


def at(ss, n):
    for s in ss:
        for c in ast.walk(s):
            if hasattr(c, "lineno") or isinstance(c, (ast.stmt, ast.expr)):
                ast.copy_location(c, n)
    return ss


class Ins(ast.NodeTransformer):
    def __init__(s, inf, raw=False):
        s.f, s.raw = inf, raw

    def visit_FunctionDef(s, n):
        s2 = Ins(True)
        n.body = many(s2, n.body)
        if getattr(n, "og", None) and not is_gen(n):
            n.decorator_list.append(
                ast.copy_location(
                    ast.fix_missing_locations(
                        ast.copy_location(ast.parse(f"__og__.guard({n.og!r})", mode="eval").body, n)
                    ),
                    n,
                )
            )
        return n

    def visit_ClassDef(s, n):
        n.body = [Ins(False).visit(x) if isinstance(x, FN + (ast.ClassDef,)) else x for x in n.body]
        return n

    def visit_Lambda(s, n):
        return n

    def loop(s, n):
        i = getattr(n, "og", None)
        if i:
            STORES[i] = names(n.body, (ast.Store,)) | (
                names([n.target], (ast.Store,)) if isinstance(n, ast.For) else set()
            )
        n.body = many(s, n.body)
        n.orelse = many(s, n.orelse)
        if not i:
            return n
        v = "__og_" + hashlib.md5(i.encode()).hexdigest()[:8]
        body = many(Flow(f"{v} = 2\nbreak", "break"), n.body)
        w = P(
            f"while True:\n try:\n  {v} = __og__.it({i!r})\n  if {v}: break\n  break\n except BaseException as {v}e:\n  __og__.hold({i!r}, {v}e)"
        )[0]
        t = w.body[0]
        a = n.body[0]
        at([w], a)
        t.body[2:2] = body
        end = at(P(f"if {v} == 2: break"), a)
        if s.f:
            end += at(
                P(f"def f():\n if type({v}) is tuple: return {v}{'' if s.raw else '[1]'}")[0].body,
                a,
            )
        n.body = [w] + end
        return n

    visit_For = visit_While = loop


def instrument(src, file):
    t = ast.parse(src)
    number(t, file)
    return ast.fix_missing_locations(ast.Module(many(Ins(False), t.body), []))


def load(path, src):
    f = path[len(W) :]
    CUR[f] = src
    t = ast.parse(src)
    TREE[f] = (t, number(t, f))
    return compile(instrument(src, f), path, "exec")


# ---- the running program ----
class Unwind(BaseException):
    def __init__(s, tick):
        s.tick = tick


class Unit:
    __slots__ = ("id", "tick", "loops", "save", "args")

    def __init__(s, i, t, a=None):
        s.id, s.tick, s.loops, s.save, s.args = i, t, {}, {}, a


def tick(i):
    global N, PAUSE, STOP, LAST
    N += 1
    if QUIET:
        return N
    if N == STOP or PAUSE:
        k = "stopped" if N == STOP else "paused"
        STOP = 0
        PAUSE = False
        ev(type=k, tick=N, unit=i, out=tail(600))
        wait_go(i)
    elif not N & 31 and time.monotonic() - LAST > 0.5:
        LAST = time.monotonic()
        ev(type="beat", tick=N, out=tail(300))
    return N


def wait_go(i):
    global STOP
    while True:
        c = ctl()
        if c["op"] == "go":
            STOP = c.get("stop", 0)
            return
        if c["op"] == "apply":
            try:
                r = apply(c["files"], c.get("body"))
                HEAL[i] = 1
                ev(type="applied", ok=True, past=r)
            except Exception as e:
                ev(type="applied", ok=False, reason=str(e)[:300])


def small(v, d=0):
    if type(v) in OLD:
        return not isinstance(v, (str, bytes)) or len(v) < 200
    if d:
        return False
    if type(v) in (list, tuple, set):
        return len(v) <= 20 and all(small(x, 1) for x in v)
    return (
        type(v) is dict and len(v) <= 20 and all(small(x, 1) and small(y, 1) for x, y in v.items())
    )


def guard(i):
    def deco(f):
        REG.setdefault(i, []).append(weakref.ref(f))
        calls = REC.setdefault(i, [0, []])

        @functools.wraps(f)
        def w(*a, **k):
            healed = False
            while True:
                u = Unit(i, 0, (a, k))
                STACK.append(u)
                d = len(STACK)
                try:
                    u.tick = tick(i)
                    calls[0] += 1
                    s = None
                    if (calls[0] <= 6 or not calls[0] % 7) and not k and all(small(x) for x in a):
                        s = copy.deepcopy(a)
                    r = f(*a, **k)
                    if s is not None and small(r):
                        calls[1].append((s, copy.deepcopy(r)))
                        del calls[1][6:-10]
                    if healed or HEAL.pop(i, 0) and not QUIET:
                        ev(type="healed", unit=i, value=rp(r, 300), args=rp(a, 300))
                    return r
                except BaseException as e:
                    del STACK[d:]
                    hold(i, e)
                    healed = True
                finally:
                    del STACK[d - 1 :]

        return w

    return deco


def it(i):
    if QUIET:
        return 0
    u = STACK[-1]
    fr = sys._getframe(1)
    loc = fr.f_locals
    if i in HEAL:
        HEAL[i] -= 1
        if HEAL[i] <= 0:
            del HEAL[i]
            ev(
                type="healed",
                unit=i,
                value=rp({n: loc[n] for n in sorted(STORES[i]) if n in loc and small(loc[n])}, 300),
            )
    u.loops[i] = tick(i)
    u.save[i] = {n: loc[n] for n in STORES[i] if n in loc}
    b = BODY.get(i)
    if not b:
        return 0
    return run_body(i, b, fr)


def run_body(i, stmts, fr):
    """Run a repaired loop body for the iteration that is in progress."""
    glob = fr.f_code.co_name == "<module>"
    loc = fr.f_locals
    st = names(stmts, (ast.Store,))
    use = names(stmts, (ast.Load, ast.Store, ast.Del))
    gd = (
        set()
        if glob
        else {
            x
            for g in ast.walk(TREE[i.split(":")[0]][1].get(i.split("#")[0], ast.Module([], [])))
            if isinstance(g, ast.Global)
            for x in g.names
        }
        & st
    )
    ps = [] if glob else sorted(n for n in loc if n in use and n not in gd)
    ps = [p for p in ps if not p.startswith("__og")]
    key = (i, id(stmts), tuple(ps))
    c = CACHE.get(key)
    if not c:
        body = many(Flow("return 2", "return 1", True), copy.deepcopy(stmts))
        body = many(Ins(True, True), body)
        f = P(
            f"def __og_b({', '.join(ps)}):\n try:\n  pass\n  return 1\n finally: __og__.back(locals())"
        )[0]
        at([f], stmts[0])
        f.body[0].body[0:1] = body
        if glob:
            f.body.insert(0, at([ast.Global(sorted(st))], stmts[0])[0]) if st else None
            f.body[-1].finalbody = at(P("pass"), stmts[0])
        elif gd:
            f.body.insert(0, at([ast.Global(sorted(gd))], stmts[0])[0])
        m = ast.fix_missing_locations(ast.Module([f], []))
        c = CACHE[key] = compile(m, fr.f_code.co_filename, "exec")
    ns = {}
    exec(c, fr.f_globals, ns)
    BACK.append((loc, st))
    try:
        return ns["__og_b"](*[loc[p] for p in ps])
    finally:
        BACK.pop()


BACK = []


def back(l):
    loc, st = BACK[-1]
    for n in st:
        if n in l:
            loc[n] = l[n]


# ---- at an error ----
def user_frames(e):
    up, f = [], sys._getframe(2)
    while f:
        if f.f_code.co_filename.startswith(W):
            up.append((f, f.f_lineno))
        f = f.f_back
    up.reverse()
    dn, tb = [], e.__traceback__
    while tb:
        if tb.tb_frame.f_code.co_filename.startswith(W):
            dn.append((tb.tb_frame, tb.tb_lineno))
        tb = tb.tb_next
    if dn and up and dn[0][0] is up[-1][0]:
        up.pop()
    return up, dn


def path(tree, line):
    """The chain of statements that contains this line."""
    out = []
    n = tree
    while True:
        for c in ast.iter_child_nodes(n):
            if isinstance(c, (ast.stmt, ast.ExceptHandler)) and c.lineno <= line <= c.end_lineno:
                out.append((n, c))
                n = c
                break
        else:
            return out


def caught(frames, e):
    """Does the program handle this error itself?"""
    for fr, line in frames:
        t = TREE.get(fr.f_code.co_filename[len(W) :])
        if not t:
            continue
        for par, c in path(t[0], line):
            if isinstance(par, ast.Try) and any(c is x for x in par.body):
                for h in par.handlers:
                    if h.type is None:
                        return True
                    try:
                        ty = eval(
                            compile(ast.Expression(h.type), "x", "eval"),
                            fr.f_globals,
                            dict(fr.f_locals),
                        )
                    except Exception:
                        return True
                    if isinstance(e, ty):
                        return True
            if isinstance(par, ast.With) and any(
                getattr(x.context_expr, "func", None) is not None
                and ast.unparse(x.context_expr.func).split(".")[-1]
                in ("suppress", "raises", "assertRaises")
                for x in par.items
            ):
                return True
    return False


SAFE = set(
    "int float str bool len min max sum abs round sorted range enumerate zip isinstance repr list dict set tuple divmod ord chr map filter any all type getattr hasattr strip lstrip rstrip split rsplit splitlines replace lower upper title startswith endswith join get items keys values format find index count partition isdigit check loads match search fullmatch findall sub group groups ValueError TypeError KeyError".split()
)


def clean(stmts, line, file, seen=()):
    """True when nothing but local variables can have changed so far."""
    for s in stmts:
        if s.lineno > line:
            break
        for n in ast.walk(s):
            if getattr(n, "lineno", 0) > line and not any(
                isinstance(x, LOOP) and x.lineno <= line <= x.end_lineno for x in ast.walk(s)
            ):
                continue
            if isinstance(n, (ast.Subscript, ast.Attribute)) and not isinstance(n.ctx, ast.Load):
                return False
            if isinstance(
                n,
                (
                    ast.Global,
                    ast.Nonlocal,
                    ast.With,
                    ast.Yield,
                    ast.YieldFrom,
                    ast.Await,
                    ast.Delete,
                    ast.Import,
                    ast.ImportFrom,
                ),
            ):
                return False
            if isinstance(n, ast.AugAssign) and isinstance(
                n.value, (ast.List, ast.ListComp, ast.Dict, ast.Set)
            ):
                return False
            if isinstance(n, ast.Call):
                q = ast.unparse(n.func).split(".")[-1]
                d = TREE[file][1].get(f"{file}:{q}") if isinstance(n.func, ast.Name) else None
                if d is not None:
                    if q not in seen and not clean(d.body, 10**9, file, (*seen, q)):
                        return False
                elif q not in SAFE:
                    return False
    return True


def situation(e):
    """Active units from the outside in, with the loops that are iterating."""
    up, dn = user_frames(e)
    us = []
    k = -1
    for fr, line in up + dn:
        c = fr.f_code
        f = c.co_filename[len(W) :]
        i = f"{f}:{c.co_qualname}"
        if c.co_name == "__og_b":
            if us:
                us[-1]["line"] = line
            continue
        while k + 1 < len(STACK) and STACK[k + 1].id != i:
            if any(u.id == i for u in STACK[k + 1 :]):
                k += 1
            else:
                break
        if k + 1 >= len(STACK) or STACK[k + 1].id != i:
            continue
        k += 1
        us.append({"id": i, "file": f, "line": line, "tick": STACK[k].tick, "u": STACK[k]})
    for x in us:
        t, fns = TREE[x["file"]]
        node = fns.get(x["id"], t)
        x["node"] = node
        x["loops"] = [
            l
            for l in sorted(own(node, LOOP), key=lambda l: l.lineno)
            if getattr(l, "og", None) in x["u"].loops
            and l.body[0].lineno <= x["line"] <= l.body[-1].end_lineno
        ]
    return us


def flat(us):
    for x in us:
        yield {
            "id": x["id"],
            "tick": x["tick"],
            "line": x["line"],
            "stmts": x["node"].body,
            "file": x["file"],
            "loop": False,
        }
        for l in x["loops"]:
            yield {
                "id": l.og,
                "tick": x["u"].loops[l.og],
                "line": x["line"],
                "stmts": l.body,
                "file": x["file"],
                "loop": True,
            }


def hold(i, e):
    if isinstance(e, Unwind):
        if (STACK[-1].loops.get(i) if "#" in i else STACK[-1].tick) == e.tick:
            restore(i)
            return
        raise e
    if (
        not isinstance(e, Exception)
        or isinstance(e, (StopIteration, StopAsyncIteration))
        or getattr(e, "__og_pass", False)
    ):
        raise e
    if HELD or QUIET:
        raise e
    up, dn = user_frames(e)
    if caught(up + dn[:0], e) or caught(dn[:1], e) and "#" in i:
        raise e
    us = situation(e) or []
    if not us:
        raise e
    tb = "".join(traceback.format_exception(type(e), e, None))
    fr_txt = "".join(
        f'  File "{x.f_code.co_filename}", line {l}, in {x.f_code.co_name}\n    {CUR.get(x.f_code.co_filename[len(W) :], "").splitlines()[l - 1 : l][0].strip() if CUR.get(x.f_code.co_filename[len(W) :]) else ""}\n'
        for x, l in up + dn
    )
    loc = {
        k: rp(v) for k, v in list((dn or up)[-1][0].f_locals.items())[:40] if not k.startswith("__")
    }
    units = list(flat(us))
    samp = [
        {"args": rp(a), "result": rp(r)}
        for a, r in REC.get(units[-1]["id"].split("#")[0], [0, []])[1][-5:]
    ]
    ev(
        type="crash",
        tick=N,
        unit=i,
        err=("Traceback (most recent call last):\n" + fr_txt + tb)[-3500:],
        locals=loc,
        samples=samp,
        units=[{"id": u["id"], "tick": u["tick"], "line": u["line"]} for u in units],
        out=tail(),
    )
    HELD.append(1)
    try:
        while True:
            c = ctl()
            if c["op"] == "plan":
                ev(type="plan", plans=[plan(f, units) for f in c["list"]])
            elif c["op"] == "die":
                e.__og_pass = True
                raise e
            elif c["op"] == "retry":
                try:
                    r = apply(c["files"], c.get("body"))
                except Exception as x:
                    ev(type="applied", ok=False, reason=str(x)[:300])
                    continue
                ev(type="applied", ok=True, past=r)
                if c["tick"] == units[-1]["tick"]:
                    restore(i)
                    return
                raise Unwind(c["tick"])
    finally:
        global PAUSE
        HELD.clear()
        PAUSE = False


HELD, HEAL, QUIET = [], {}, False


def restore(i):
    if "#" not in i:
        return
    HEAL[i] = 2
    fr = sys._getframe(2)
    for n, v in STACK[-1].save.get(i, {}).items():
        fr.f_locals[n] = v


# ---- planning and installing repairs ----
D = lambda n: ast.dump(n)


def blank(node, og):
    n = copy.deepcopy(node)
    for l in ast.walk(n):
        if getattr(l, "og", None) == og:
            l.body = [ast.Pass()]
    return D(n)


def parts(t):
    """Split a module into functions, classes without their methods, and other statements."""
    rest = []
    for s in t.body:
        if isinstance(s, FN):
            rest.append(("fn", s.name, None))
        elif isinstance(s, ast.ClassDef):
            c = copy.deepcopy(s)
            c.body = [x for x in c.body if not isinstance(x, FN)] or [ast.Pass()]
            rest.append(("cls", s.name, D(c)))
        else:
            rest.append(("st", s, D(s)))
    return rest


def changes(files):
    out = []
    for f, src in files.items():
        if not f.endswith(".py") or f not in CUR or CUR[f] == src:
            continue
        try:
            t = ast.parse(src)
        except SyntaxError as e:
            raise ValueError(f"syntax error: {e}")
        nf = number(t, f)
        ot, of = TREE[f]
        out.append((f, src, t, nf, ot, of))
    return out


def plan(files, units):
    try:
        targets = []
        changed = changes(files)
        if not changed:
            return {"ok": False, "reason": "no change"}
        for f, src, t, nf, ot, of in changed:
            if "odgra" in CUR[f]:
                left = checks(t)
                for x in checks(ot):
                    if x not in left:
                        return {"ok": False, "reason": "removes or changes a check()"}
                    left.remove(x)
            act = [u for u in units if u["file"] == f]
            for i, node in of.items():
                if i in nf and D(nf[i]) == D(node) or ".<locals>." in i:
                    continue
                mine = [u for u in act if u["id"].split("#")[0] == i]
                if not mine:
                    continue
                if i not in nf:
                    return {"ok": False, "reason": f"removes running function {i}"}
                hit = next(
                    (
                        u
                        for u in reversed(mine)
                        if u["loop"] and blank(node, u["id"]) == blank(nf[i], u["id"])
                    ),
                    None,
                )
                targets.append(hit or next(u for u in mine if not u["loop"]))
            old = [x[2] for x in parts(ot) if x[0] != "fn"]
            new = [x for x in parts(t) if x[0] != "fn"]
            for k, s, d in new:
                if (
                    d in old
                    or k == "cls"
                    and not any(x[0] == "cls" and x[1] == s for x in parts(ot))
                ):
                    continue
                if k == "st" and isinstance(
                    s, (ast.Import, ast.ImportFrom, ast.Assign, ast.AnnAssign)
                ):
                    continue
                if k == "cls":
                    return {"ok": False, "reason": f"changes the body of class {s}"}
                hit = next(
                    (
                        u
                        for u in reversed(act)
                        if u["loop"]
                        and u["id"].startswith(f"{f}:<module>#")
                        and any(
                            x[0] == "st" and blank(x[1], u["id"]) == blank(s, u["id"])
                            for x in parts(ot)
                        )
                    ),
                    None,
                )
                if not hit:
                    return {"ok": False, "reason": "changes top-level code that already ran"}
                targets.append(hit)
        g = min(targets, key=lambda u: u["tick"]) if targets else units[-1]
        if not g["loop"] and N - g["tick"] > 60:
            return {"ok": False, "reason": f"would restart {g['id']} from the beginning"}
        k = units.index(g)
        ok = all(clean(u["stmts"], u["line"], u["file"]) for u in units[k:])
        return {
            "ok": True,
            "unit": g["id"],
            "tick": g["tick"],
            "body": g["id"] if g["loop"] else None,
            "clean": ok,
        }
    except Exception as e:
        return {"ok": False, "reason": str(e)[:200]}


def codes(c, out):
    for x in c.co_consts:
        if isinstance(x, types.CodeType):
            out.setdefault(x.co_qualname, x)
            codes(x, out)
    return out


def on_alarm(*a):
    raise TimeoutError("too slow")


def apply(files, body):
    global QUIET
    past = []
    for f, src, t, nf, ot, of in changes(files):
        m = (
            sys.modules["__main__"]
            if MAIN == f
            else next(
                (m for m in list(sys.modules.values()) if getattr(m, "__file__", "") == W + f), None
            )
        )
        tree = instrument(src, f)
        allc = codes(compile(tree, W + f, "exec"), {})
        g = m.__dict__
        old = {x[2] for x in parts(ot) if x[0] == "st"}
        ch = [i for i, n in nf.items() if i not in of or D(of[i]) != D(n)]
        for k, s, d in parts(t):  # new imports, constants and functions
            if (
                k == "st"
                and d not in old
                and isinstance(s, (ast.Import, ast.ImportFrom, ast.Assign, ast.AnnAssign))
            ):
                exec(compile(ast.fix_missing_locations(ast.Module([s], [])), W + f, "exec"), g)
        for s in tree.body:
            n = getattr(s, "name", None)
            if (
                isinstance(s, FN)
                and f"{f}:{n}" not in of
                or isinstance(s, ast.ClassDef)
                and not any(isinstance(x, ast.ClassDef) and x.name == n for x in ot.body)
            ):
                exec(compile(ast.fix_missing_locations(ast.Module([s], [])), W + f, "exec"), g)
        for i in ch:
            if i not in of:
                if "." in i.split(":")[1].replace("<locals>", "") and ".<locals>." not in i:
                    cn, mn = i.split(":")[1].rsplit(".", 1)
                    c = g.get(cn)
                    node = next(
                        x
                        for s in tree.body
                        if isinstance(s, ast.ClassDef) and s.name == cn
                        for x in s.body
                        if getattr(x, "name", "") == mn
                    )
                    ns = {}
                    exec(
                        compile(ast.fix_missing_locations(ast.Module([node], [])), W + f, "exec"),
                        g,
                        ns,
                    )
                    setattr(c, mn, ns[mn])
                continue
            for k in [k for k in BODY if k.split("#")[0] == i]:
                del BODY[k]
            if D(of[i].args) != D(nf[i].args) and [a.arg for a in of[i].args.args] != [
                a.arg for a in nf[i].args.args
            ]:
                raise ValueError(f"changes the parameters of {i}")
            c = allc.get(i.split(":")[1])
            for r in REG.get(i, []):
                fn = r()
                if fn is None:
                    continue
                if c is None or c.co_freevars != fn.__code__.co_freevars:
                    raise ValueError(f"cannot swap {i} while it is alive")
                fn.__code__ = c
        if body and body.startswith(f + ":"):
            node = nf.get(body.split("#")[0], t)
            lp = next(l for l in own(node, LOOP) if getattr(l, "og", None) == body)
            if (
                k := next(
                    (
                        l
                        for l in own(of.get(body.split("#")[0], ot), LOOP)
                        if getattr(l, "og", None) == body
                    ),
                    None,
                )
            ) is None or D(k) != D(lp):
                BODY[body] = lp.body
                STORES[body] = STORES.get(body, set()) | names(lp.body, (ast.Store,))
        CUR[f] = src
        TREE[f] = (t, nf)
        with open(W + f, "w") as h:
            h.write(src)
        for i in ch:  # a repair must not change answers that were already given
            if i not in of or not clean(nf[i].body, 10**9, f):
                continue
            fn = next((r() for r in REG.get(i, []) if r()), None)
            for a, want in REC.get(i, [0, []])[1]:
                QUIET = True
                d = len(STACK)
                signal.signal(signal.SIGALRM, on_alarm)
                signal.setitimer(signal.ITIMER_REAL, 1)
                try:
                    got = fn(*copy.deepcopy(a))
                except Exception as e:
                    got = e
                finally:
                    signal.setitimer(signal.ITIMER_REAL, 0)
                    QUIET = False
                    del STACK[d:]
                if isinstance(got, Exception) or got != want and not (got != got and want != want):
                    past.append(
                        {"fn": i.split(":")[1], "args": rp(a), "was": rp(want), "now": rp(got)}
                    )
    return past[:5]


# ---- pick and check: fork the world from inside the program ----
PICKS = 0


class CheckFailed(AssertionError):
    pass


def pick(options, *more):
    """Split the computer here, one world per option. Returns the first option whose world survives."""
    global STOP, PAUSE, PICKS
    o = [options, *more] if more or isinstance(options, (str, bytes)) else list(options)
    if len(o) > 64:
        raise ValueError("pick() takes at most 64 options")
    if QUIET:
        raise RuntimeError("pick() cannot run here")
    if not o:
        return check(False, "pick() had nothing to choose from")
    if len(o) == 1:
        return o[0]
    PICKS += 1
    ev(
        type="pick",
        tick=N,
        line=sys._getframe(1).f_lineno,
        options=[getattr(x, "__name__", None) or rp(x, 60) for x in o],
        out=tail(300),
    )
    while True:
        c = ctl()
        if c["op"] == "take":
            STOP = c.get("stop", 0)
            PAUSE = False
            return o[c["i"]]


def check(ok, why=""):
    """A world where this is false dies. Without a pick() before it, it is an error Odgra repairs."""
    if ok:
        return ok
    fr = sys._getframe(1)
    if fr.f_code.co_name == "pick":
        fr = fr.f_back
    why = (
        str(why)
        or (
            CUR.get(fr.f_code.co_filename[len(W) :], "").splitlines()[fr.f_lineno - 1 : fr.f_lineno]
            or ["check failed"]
        )[0].strip()
    )
    if QUIET or not PICKS:
        raise CheckFailed(why)
    ev(type="dead", tick=N, line=fr.f_lineno, reason=why[:200], out=tail(600))
    while True:
        ctl()


def checks(t):
    return [
        D(n)
        for n in ast.walk(t)
        if isinstance(n, ast.Call) and ast.unparse(n.func).split(".")[-1] == "check"
    ]


def on_pause(*a):
    global PAUSE
    PAUSE = True


MAIN = ""


def main():
    global MAIN, LAST
    me = types.ModuleType("__og__")
    g = globals()
    for k in ("guard", "it", "hold", "back"):
        setattr(me, k, g[k])
    pub = types.ModuleType("odgra", "Computers that fork.")
    pub.pick, pub.check, pub.CheckFailed = pick, check, CheckFailed
    sys.modules["odgra"] = pub
    builtins.__og__ = me
    signal.signal(signal.SIGUSR2, on_pause)
    with open(B + "life.pid", "w") as f:
        f.write(str(os.getpid()))
    o0 = mach.SourceFileLoader.source_to_code

    def s2c(self, data, path, *, _optimize=-1):
        if str(path).startswith(W):
            return load(str(path), data.decode() if isinstance(data, bytes) else data)
        return o0(self, data, path, _optimize=_optimize)

    mach.SourceFileLoader.source_to_code = s2c
    sys.dont_write_bytecode = True
    warm()
    global STOP
    c = ctl()
    MAIN = c["main"]
    STOP = c.get("stop", 0)
    os.chdir(W)
    sys.path[0] = W
    sys.argv = [W + MAIN, *c.get("argv", [])]
    fd = os.open(B + "prog.out", os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
    os.dup2(fd, 1)
    os.dup2(fd, 2)
    os.dup2(os.open("/dev/null", os.O_RDONLY), 0)
    m = types.ModuleType("__main__")
    m.__file__ = W + MAIN
    m.__builtins__ = builtins
    sys.modules["__main__"] = m
    code, err = 0, None
    LAST = time.monotonic()
    STACK.append(Unit(MAIN + ":<module>", 0))
    try:
        with open(W + MAIN) as f:
            src = f.read()
        exec(load(W + MAIN, src), m.__dict__)
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else int(e.code is not None)
    except BaseException as e:
        code, err = 1, "".join(traceback.format_exception(e))[-3000:]
    t = tail(6000)
    with open(B + "prog.out", "rb") as f:
        h = hashlib.sha256(f.read()).hexdigest()
    ev(type="done", code=code, err=err, out=t, sha=h, tick=N)
    os._exit(0)


def warm():
    src = "def f(x):\n    for a in x:\n        if a: continue\n        y = int(a) + 1\n    return y\nfor i in range(2):\n    try: f([0, 1])\n    except ValueError: pass\n"
    f = W + "warm.py"
    STACK.append(Unit("warm.py:<module>", 0))
    exec(load(f, src), {"__name__": "w"})
    STACK.clear()
    for d in (CUR, TREE, REG, REC, STORES):
        d.clear()
    global N
    N = 0


if __name__ == "__main__":
    main()
