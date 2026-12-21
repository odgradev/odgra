"""Odgra storm: run a command on its worst day.

First the command runs in peace while ptrace records every system call that
changes a file in /work. Then the same command runs again under one disaster,
from the same starting files. Because the changes are numbered, "killed" does not
mean a random moment: the program is stopped right after change 1, 2, 3 and so on,
which is where half-written files live.
"""

import ctypes, os, pickle, signal, struct, time, resource

WORK = "/work"
LIBC = ctypes.CDLL(None, use_errno=True)
LIBC.ptrace.argtypes = [ctypes.c_long, ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p]
TRACEME, CONT, CONT_SYSCALL, GETREGS, SETREGS, SETOPTIONS = 0, 7, 24, 12, 13, 0x4200
# good syscall stops; follow fork, vfork, clone, exec; stop at the filter; kill everything if we die
OPTIONS = 1 | 2 | 4 | 8 | 16 | 0x80 | 0x100000
FILTER_STOP = signal.SIGTRAP | 7 << 8
WALL = 0x40000000
ORIG_EAX, EAX = 11, 6
ENOSPC, EROFS = 28, 30

# i386 system calls that change files: number -> (name, how to find the path)
CALLS = {
    4: ("write", "fd"),
    146: ("write", "fd"),
    181: ("write", "fd"),
    334: ("write", "fd"),
    187: ("write", "fd"),
    239: ("write", "fd"),
    377: ("write", "fd3"),
    93: ("truncate", "fd"),
    194: ("truncate", "fd"),
    92: ("truncate", "path1"),
    193: ("truncate", "path1"),
    5: ("open", "path1"),
    8: ("create", "path1"),
    295: ("open", "path2"),
    10: ("delete", "path1"),
    301: ("delete", "path2"),
    40: ("delete", "path1"),
    39: ("make folder", "path1"),
    296: ("make folder", "path2"),
    38: ("rename", "path1"),
    302: ("rename", "path2"),
    353: ("rename", "path2"),
    9: ("link", "path2"),
    83: ("link", "path2"),
}
GROWS = {"write", "create", "make folder", "link"}


def bpf():
    """A seccomp filter that stops the program only at calls that may change a file. Everything else,
    which is nearly everything, runs at full speed."""
    TRACE, ALLOW = 0x7FF00000, 0x7FFF0000
    load = lambda at: (0x20, 0, 0, at)
    plain = [n for n, (name, _) in CALLS.items() if name != "open"]
    prog = [load(0)]
    # open: look at the flags too
    for n, flags_at in ((5, 24), (295, 32)):
        prog += [
            (0x15, 0, 4, n),
            load(flags_at),
            (0x45, 0, 1, 0x240),
            (6, 0, 0, TRACE),
            (6, 0, 0, ALLOW),
        ]
    for n in plain:
        prog += [(0x15, 0, 1, n), (6, 0, 0, TRACE)]
    prog.append((6, 0, 0, ALLOW))
    return b"".join(struct.pack("<HBBI", *i) for i in prog), len(prog)


CODE, STEPS = bpf()
CODE = ctypes.create_string_buffer(CODE, len(CODE))
PROG = ctypes.create_string_buffer(struct.pack("<HxxI", STEPS, ctypes.addressof(CODE)))


class TimeUp(BaseException):
    """Not a TimeoutError: that is an OSError, and a handler for those could swallow it."""


class Regs(ctypes.Structure):
    _fields_ = [("r", ctypes.c_uint32 * 17)]


def ptrace(op, pid, addr=0, data=0):
    return LIBC.ptrace(op, pid, addr, data)


def read_text(pid, addr):
    try:
        with open(f"/proc/{pid}/mem", "rb") as f:
            f.seek(addr)
            return f.read(512).split(b"\0")[0].decode("utf8", "replace")
    except OSError:
        return ""


def change(pid, r):
    """(name, path) when this system call is about to change a file in /work."""
    c = CALLS.get(r[ORIG_EAX])
    if not c:
        return None
    name, where = c
    args = r[0:5]
    if name == "open":
        flags = args[1] if where == "path1" else args[2]
        if not flags & 0x240:  # neither O_CREAT nor O_TRUNC
            return None
    try:
        if where.startswith("fd"):
            path = os.readlink(f"/proc/{pid}/fd/{args[2] if where == 'fd3' else args[0]}")
        else:
            path = read_text(pid, args[0] if where == "path1" else args[1])
            if not path.startswith("/"):
                path = os.path.join(os.readlink(f"/proc/{pid}/cwd"), path)
            path = os.path.normpath(path)
    except OSError:
        return None
    if not path.startswith(WORK + "/") or "__pycache__" in path:
        return None
    if name == "open":
        try:
            if flags & 0x200 and os.path.getsize(path):
                name = "empty"
            elif os.path.exists(path):
                return None
            else:
                name = "create"
        except OSError:
            name = "create"
    return name, path[len(WORK) + 1 :]


def run(command, seconds, kill_after=0, full_from=0, readonly=False):
    """Run a shell command under ptrace. Returns its fate and the changes it made."""
    log = "/odgra/storm.out"
    t = time.monotonic()
    pid = os.fork()
    if pid == 0:
        os.setpgid(0, 0)
        resource.setrlimit(resource.RLIMIT_AS, (-1, -1))
        fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
        os.dup2(os.open("/dev/null", os.O_RDONLY), 0)
        os.dup2(fd, 1)
        os.dup2(fd, 2)
        os.chdir(WORK)
        ptrace(TRACEME, 0)
        os.kill(os.getpid(), signal.SIGSTOP)
        LIBC.prctl(38, 1, 0, 0, 0)  # no new privileges, required for a filter
        if LIBC.prctl(22, 2, ctypes.addressof(PROG), 0, 0):
            os._exit(125)
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "HOME": "/root"}
        env.pop("PYTHONPATH", None)
        os.execve("/bin/sh", ["sh", "-c", command], env)
    os.waitpid(pid, WALL)
    ptrace(SETOPTIONS, pid, 0, OPTIONS)
    ptrace(CONT, pid)
    events, inside, code, killed, late, regs = [], {}, None, False, False, Regs()

    def alarm(*a):
        raise TimeUp

    old = signal.signal(signal.SIGALRM, alarm)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        while True:
            try:
                p, st = os.waitpid(-1, WALL)
            except ChildProcessError:
                break
            if os.WIFEXITED(st) or os.WIFSIGNALED(st):
                inside.pop(p, None)
                if p == pid:
                    code = os.waitstatus_to_exitcode(st)
                    break
                continue
            sig = os.WSTOPSIG(st)
            at_filter = st >> 8 == FILTER_STOP
            if sig != signal.SIGTRAP | 0x80 and not at_filter:
                # stops caused by tracing itself are swallowed, real signals are passed on
                own = sig == signal.SIGTRAP or sig == signal.SIGSTOP
                ptrace(CONT, p, 0, 0 if own else sig)
                continue
            if not at_filter:  # the call is finished
                e = inside.pop(p, None)
                if e:
                    ptrace(GETREGS, p, 0, ctypes.addressof(regs))
                    if e[2]:
                        regs.r[EAX] = -e[2] & 0xFFFFFFFF
                        ptrace(SETREGS, p, 0, ctypes.addressof(regs))
                    elif regs.r[EAX] < 0xFFFFF000:
                        events.append(e[:2])
                        if len(events) == kill_after:
                            killed = True
                            break
            else:
                ptrace(GETREGS, p, 0, ctypes.addressof(regs))
                e = change(p, regs.r)
                fail = 0
                if e and readonly:
                    fail = EROFS
                elif e and full_from and len(events) + 1 >= full_from and e[0] in GROWS:
                    fail = ENOSPC
                if fail:
                    regs.r[ORIG_EAX] = 0xFFFFFFFF  # skip the call, then report the error
                    ptrace(SETREGS, p, 0, ctypes.addressof(regs))
                inside[p] = e and (*e, fail)
            # after a call that matters, stop once more when it returns
            ptrace(CONT_SYSCALL if inside.get(p) else CONT, p)
    except TimeUp:
        late = True
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, old)
    for q in {pid, *inside}:
        try:
            os.kill(q, signal.SIGKILL)
        except OSError:
            pass
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        pass
    while True:
        try:
            os.waitpid(-1, WALL)
        except ChildProcessError:
            break
    with open(log, "rb") as f:
        out = f.read()[-20000:].decode("utf8", "replace")
    return {
        "code": code,
        "out": out,
        "late": late,
        "killed": killed,
        "events": events,
        "ms": round((time.monotonic() - t) * 1000),
    }


# ---- the files in /work ----
def snapshot():
    files = {}
    for d, sub, names in os.walk(WORK):
        sub[:] = [x for x in sub if x != "__pycache__"]
        for n in names:
            p = os.path.join(d, n)
            if os.path.isfile(p) and not os.path.islink(p):
                with open(p, "rb") as f:
                    files[p[len(WORK) + 1 :]] = f.read()
    return files


def restore(files):
    now = snapshot()
    for p in now:
        if p not in files:
            os.remove(f"{WORK}/{p}")
    for d, sub, _ in os.walk(WORK, topdown=False):
        rel = d[len(WORK) + 1 :]
        if rel and not any(p.startswith(rel + "/") for p in files):
            try:
                os.rmdir(d)
            except OSError:
                pass
    for p, b in files.items():
        if now.get(p) != b:
            os.makedirs(os.path.dirname(f"{WORK}/{p}"), exist_ok=True)
            with open(f"{WORK}/{p}", "wb") as f:
                f.write(b)


def damage(before, after, good):
    """Files that existed before and are now neither the old, the new, nor a step between them."""
    bad = []
    for p, old in before.items():
        new = good.get(p)
        now = after.get(p)
        if now == old or now == new:
            continue
        if (
            now is not None
            and new is not None
            and new.startswith(now)
            and now.startswith(old)
            and old
        ):
            continue
        bad.append(
            {
                "file": p,
                "was": len(old),
                "now": None if now is None else len(now),
            }
        )
    return bad


def patient(command, seconds, **how):
    """Calling a slow program stuck would be a false accusation, so it gets a second, much longer chance."""
    before = snapshot()
    o = run(command, seconds, **how)
    if o["late"]:
        restore(before)
        o = run(command, max(45, seconds * 3), **how)
    return o


def tail(o):
    return o["out"].strip()[-700:]


def calm(command, seconds):
    """Three quiet runs: the reference, a repeat to see what varies, and a second run on top."""
    before = snapshot()
    for p in before:
        os.utime(f"{WORK}/{p}", (0, os.path.getmtime(f"{WORK}/{p}")))
    a = patient(command, seconds)
    read = [
        p
        for p in before
        if os.path.exists(f"{WORK}/{p}")
        and os.stat(f"{WORK}/{p}").st_atime > 0
        and not p.endswith((".py", ".sh"))
    ]
    s1 = snapshot()
    again = s2 = None
    if a["code"] == 0:
        s2_run = patient(command, seconds)
        s2 = snapshot() if s2_run["code"] == 0 else s1
        restore(before)
        again = patient(command, seconds)
        s1b = snapshot()
        shaky = sorted(p for p in {*s1, *s1b} if s1.get(p) != s1b.get(p))
    else:
        shaky = []
    restore(before)
    return {
        "before": before,
        "after": s1,
        "twice": s2,
        "read": sorted(read),
        "events": a["events"],
        "code": a["code"],
        "late": a["late"],
        "out": a["out"],
        "ms": a["ms"],
        "shaky": shaky,
        "steady": again is not None and again["out"] == a["out"],
    }


def same(files, want, shaky):
    return {p: b for p, b in files.items() if p not in shaky} == {
        p: b for p, b in want.items() if p not in shaky
    }


RANK = {"damaged": 6, "silent": 5, "hangs": 4, "crashes": 3, "changed": 2, "stops": 1, "fine": 0}


def verdict(o, base, c, strict=True, crash="stops", altered=None):
    """What became of one run. base: the files it started from. altered: the input we changed."""
    after = snapshot()
    skip = {*c["shaky"]}
    if altered and after.get(altered) == base.get(altered):
        skip.add(altered)
        # a faithful copy of the altered input is correct behaviour
        skip.update(p for p in after if altered in base and after[p] == base[altered])
    ruined = [d for d in damage(base, after, c["after"]) if d["file"] not in skip]
    if o["late"]:
        return {"fate": "hangs", "out": tail(o)}
    if o["code"] != 0:
        if ruined:
            return {"fate": "damaged", "files": ruined, "out": tail(o)}
        return {"fate": crash, "out": tail(o)}
    if same(after, c["after"], skip) and (o["out"] == c["out"] or not c["steady"]):
        return {"fate": "fine", "out": tail(o)}
    lost = sorted(p for p in c["after"] if p not in skip and after.get(p) != c["after"][p])[:5]
    return {"fate": "silent" if strict else "changed", "lost": lost, "out": tail(o)}


def spread(n, most):
    """At most this many numbers from 1 to n, always with both ends."""
    if n <= most:
        return list(range(1, n + 1))
    return sorted({1 + round(i * (n - 1) / (most - 1)) for i in range(most)})


def killed(command, seconds, c, end):
    tried, worst = 0, {"fate": "fine"}
    # the moment right after a file was emptied is the likeliest to hurt, so look there first
    empty = [i + 1 for i, e in enumerate(c["events"]) if e[0] in ("empty", "delete", "truncate")][
        :6
    ]
    for k in list(dict.fromkeys(empty + spread(len(c["events"]), 14))):
        if time.monotonic() > end:
            break
        restore(c["before"])
        o = run(command, seconds, kill_after=k)
        if not o["killed"]:
            continue
        tried += 1
        after = snapshot()
        what, file = o["events"][-1]
        ruined = [d for d in damage(c["before"], after, c["after"]) if d["file"] not in c["shaky"]]
        moment = {"step": k, "what": what, "file": file}
        if ruined:
            return {"fate": "damaged", "files": ruined, "moment": moment, "tried": tried}, tried
        o = patient(command, seconds)
        after = snapshot()
        # a leftover temporary file is worth a note, but it does not make the result wrong
        left = sorted(p for p in after if p not in c["before"] and p not in c["after"])
        after = {p: b for p, b in after.items() if p not in left}
        now = {"moment": moment, "again": True, "out": tail(o)}
        if o["late"]:
            now["fate"] = "hangs"
        elif o["code"] != 0:
            now["fate"] = "crashes"
        elif same(after, c["after"], c["shaky"]):
            now = {"fate": "fine"}
        elif same(after, c["twice"], c["shaky"]):
            now.update(fate="changed", twice=True)
        else:
            now["fate"] = "silent"
            now["lost"] = sorted(
                p for p in c["after"] if p not in c["shaky"] and after.get(p) != c["after"][p]
            )[:5]
        behind = worst.get("left") or left[:1]
        if RANK[now["fate"]] > RANK[worst["fate"]]:
            worst = now
        if behind:
            worst["left"] = behind
        if worst["fate"] == "hangs":
            break
    return worst, tried


def storm(req):
    kind, command = req["storm"], req["command"]
    seconds = req.get("seconds", 20)
    if kind == "calm":
        c = calm(command, seconds)
        with open("/odgra/calm", "wb") as f:
            pickle.dump(c, f)
        return {
            "code": c["code"],
            "late": c["late"],
            "out": c["out"].strip()[-1500:],
            "read": c["read"],
            "changes": len(c["events"]),
            "shaky": c["shaky"],
            "steady": c["steady"],
            "ms": c["ms"],
        }
    with open("/odgra/calm", "rb") as f:
        c = pickle.load(f)
    end = time.monotonic() + 80
    seconds = min(seconds, max(3, c["ms"] * 4 / 1000 + 2))
    if kind in ("killed", "full", "readonly") and not c["events"]:
        return {"fate": "skipped", "why": "it does not write files"}
    if kind == "killed":
        v, n = killed(command, seconds, c, end)
        return {**v, "tried": n}
    if kind == "full":
        worst = None
        steps = [i + 1 for i, e in enumerate(c["events"]) if e[0] in GROWS] or [1]
        picks = [steps[i - 1] for i in spread(len(steps), 8)]
        for k in picks:
            if time.monotonic() > end:
                break
            restore(c["before"])
            v = verdict(patient(command, seconds, full_from=k), c["before"], c)
            v["moment"] = {"step": k, "what": c["events"][k - 1][0], "file": c["events"][k - 1][1]}
            if worst is None or RANK[v["fate"]] > RANK[worst["fate"]]:
                worst = v
            if v["fate"] == "hangs":
                break
        return {**(worst or {"fate": "skipped", "why": "it ran out of time"}), "tried": len(picks)}
    if kind == "readonly":
        return verdict(patient(command, seconds, readonly=True), c["before"], c)
    if kind in ("2038", "leap"):
        now = time.clock_gettime(time.CLOCK_REALTIME)
        time.clock_settime(time.CLOCK_REALTIME, (1 << 31) + 5 if kind == "2038" else 1835438400)
        o = patient(command, seconds)
        time.clock_settime(time.CLOCK_REALTIME, now)
        return verdict(o, c["before"], c, strict=False, crash="crashes")
    if not c["read"]:
        return {"fate": "skipped", "why": "it does not read data files"}
    worst = None
    for p in c["read"][:4]:
        b = c["before"][p]
        files = dict(c["before"])
        if kind == "missing":
            del files[p]
        elif kind == "cut":
            # at the end of a line if there is one: nothing looks broken there, so it slips through
            half = len(b) // 2
            files[p] = b[: b.rfind(b"\n", 0, half) + 1 or half]
        elif kind == "windows":
            try:
                b.decode("utf8")
            except UnicodeDecodeError:
                continue
            files[p] = b"\xef\xbb\xbf" + b.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        restore(files)
        v = verdict(patient(command, seconds), files, c, strict=False, altered=p)
        v["input"] = p
        if worst is None or RANK[v["fate"]] > RANK[worst["fate"]]:
            worst = v
    return worst or {"fate": "skipped", "why": "its data files are not text"}
