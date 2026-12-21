"""Odgra laptop machine: full-speed Linux worlds that can be forked.

Runs as root inside Odgra's own Linux system. Every world is a btrfs subvolume, so a
copy of a whole disk takes milliseconds, whatever its size. A world has its own processes,
network and mounts. It loses every dangerous capability before the first command runs.

One JSON request per line on stdin, one JSON answer per line on stdout. When stdin
closes, every world and checkpoint of this session is removed.
"""

import base64, ctypes, fcntl, json, os, shutil, signal, struct, subprocess, sys, threading, time

DISK, TOP, RUN = "/var/lib/odgra.btrfs", "/w", "/run/odgra"
CGROUP = "/sys/fs/cgroup"
NET = "10.213"
LIBC = ctypes.CDLL(None, use_errno=True)
NEWNS, NEWUTS, NEWIPC, NEWPID, NEWNET = 0x20000, 0x4000000, 0x8000000, 0x20000000, 0x40000000
# chown, dac_override, fowner, fsetid, kill, setgid, setuid, setpcap, net_bind_service, audit_write, setfcap
CAPS = sum(1 << c for c in (0, 1, 3, 4, 5, 6, 7, 8, 10, 29, 31))
ENV = {
    "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "HOME": "/root",
    "LANG": "C.UTF-8",
    "DEBIAN_FRONTEND": "noninteractive",
    "CI": "1",
}


def do(*args, **kw):
    r = subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL, **kw)
    if r.returncode:
        raise RuntimeError(f"{args[0]} {args[1]}: {r.stderr.strip()[-300:]}")
    return r.stdout


def libc(name, *args):
    if getattr(LIBC, name)(*args) == -1:
        e = ctypes.get_errno()
        raise OSError(e, f"{name}: {os.strerror(e)}")


def block():
    """The filter every program in a world runs under. It closes parts of the kernel that ordinary
    programs do not need: new namespaces, mounts, kernel modules, BPF, keys, direct talk to the host."""
    load = lambda at: (0x20, 0, 0, at)
    ok, no, missing = (6, 0, 0, 0x7FFF0000), (6, 0, 0, 0x50001), (6, 0, 0, 0x50026)
    prog = [load(4), (0x15, 1, 0, 0xC000003E), no, load(0), (0x35, 0, 1, 0x40000000), no]
    for n in (
        *(165, 166, 155, 272, 308, 161),  # mount, umount2, pivot_root, unshare, setns, chroot
        *(175, 176, 313, 246, 320, 169),  # kernel modules, kexec, reboot
        *(321, 298, 323, 425, 426, 427),  # bpf, perf, userfaultfd, io_uring
        *(248, 249, 250, 303, 304, 103),  # keys, file handles, kernel log
        *(428, 429, 430, 431, 432, 433, 442),  # the newer mount calls
    ):
        prog += [(0x15, 0, 1, n), no]
    prog += [(0x15, 0, 1, 435), missing]  # clone3: libc falls back to clone, which can be checked
    prog += [(0x15, 0, 4, 56), load(16), (0x45, 0, 1, 0x7E020000), no, ok]  # clone with namespaces
    prog += [(0x15, 0, 4, 41), load(16), (0x15, 0, 1, 40), no, ok]  # sockets to the Windows host
    prog.append(ok)
    code = ctypes.create_string_buffer(b"".join(struct.pack("<HBBI", *i) for i in prog))
    libc("prctl", 22, 2, ctypes.create_string_buffer(struct.pack("<HxxxxxxQ", len(prog), ctypes.addressof(code))), 0, 0)


def drop():
    """Give up everything that could reach outside the world. Cannot be undone."""
    for c in range(64):
        if not CAPS >> c & 1:
            LIBC.prctl(24, c, 0, 0, 0)
    LIBC.prctl(47, 4, 0, 0, 0)  # no ambient capabilities
    low, high = CAPS & 0xFFFFFFFF, CAPS >> 32
    head = ctypes.create_string_buffer(struct.pack("<Ii", 0x20080522, 0))
    data = ctypes.create_string_buffer(struct.pack("<6I", low, low, 0, high, high, 0))
    libc("capset", head, data)
    libc("prctl", 38, 1, 0, 0, 0)  # programs can never gain more
    block()


# ---- the inside of a world, each in a process of its own ----
def init(root, name):
    """Process 1 of a world: build its view of the system, then only collect finished processes."""
    with open(f"/run/netns/{name}") as f:
        os.setns(f.fileno(), NEWNET)
    os.unshare(NEWNS | NEWPID | NEWIPC | NEWUTS)
    if pid := os.fork():
        print(pid, flush=True)
        os.waitpid(pid, 0)
        return
    LIBC.prctl(1, signal.SIGKILL, 0, 0, 0)
    for d in ("proc", "sys", "dev"):
        if os.path.islink(f"{root}/{d}") or not os.path.isdir(f"{root}/{d}"):
            raise RuntimeError(f"/{d} is not a folder")
    do("mount", "--make-rprivate", "/")
    do("mount", "--bind", root, root)
    do("mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", f"{root}/proc")
    do("mount", "-t", "sysfs", "-o", "ro,nosuid,nodev,noexec", "sysfs", f"{root}/sys")
    for d in ("sys", "sysrq-trigger", "irq", "bus", "fs"):
        p = f"{root}/proc/{d}"
        if os.path.exists(p):
            do("mount", "--bind", p, p)
            do("mount", "-o", "remount,bind,ro", p)
    dev = f"{root}/dev"
    do("mount", "-t", "tmpfs", "-o", "mode=755,size=1m", "tmpfs", dev)
    for n in ("null", "zero", "full", "random", "urandom", "tty"):
        open(f"{dev}/{n}", "w").close()
        do("mount", "--bind", f"/dev/{n}", f"{dev}/{n}")
    for d in ("pts", "shm"):
        os.mkdir(f"{dev}/{d}")
    do("mount", "-t", "devpts", "-o", "newinstance,ptmxmode=0666,mode=620", "devpts", f"{dev}/pts")
    do("mount", "-t", "tmpfs", "-o", "nosuid,nodev,size=1g", "tmpfs", f"{dev}/shm")
    os.symlink("pts/ptmx", f"{dev}/ptmx")
    for n, to in (("fd", "fd"), ("stdin", "fd/0"), ("stdout", "fd/1"), ("stderr", "fd/2")):
        os.symlink(f"/proc/self/{to}", f"{dev}/{n}")
    os.chdir(root)
    libc("syscall", 155, b".", b".")  # pivot_root, with the old root stacked below
    libc("umount2", b".", 2)
    os.chdir("/")
    libc("sethostname", b"odgra", 5)
    drop()
    signal.signal(signal.SIGCHLD, lambda *a: None)
    print("ready", flush=True)
    null = os.open("/dev/null", os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(null, fd)
    while True:
        try:
            os.waitpid(-1, 0)
        except ChildProcessError:
            signal.pause()


def enter(pid, command):
    """Run a shell command in a world. Privileges are dropped before anything in it is executed."""
    fds = [
        (os.open(f"/proc/{pid}/ns/{n}", os.O_RDONLY), k)
        for n, k in (("ipc", NEWIPC), ("uts", NEWUTS), ("net", NEWNET), ("pid", NEWPID), ("mnt", NEWNS))
    ]
    for fd, kind in fds:
        os.setns(fd, kind)
        os.close(fd)
    if child := os.fork():
        st = os.waitstatus_to_exitcode(os.waitpid(child, 0)[1])
        os._exit(st if st >= 0 else 128 - st)
    os.setsid()
    os.chdir("/work")
    drop()
    os.execve("/bin/sh", ["sh", "-c", command], ENV)


# ---- the keeper ----
class Keeper:
    def __init__(self):
        self.lock = threading.Lock()
        self.worlds, self.n, self.feeds = {}, 0, {}
        os.makedirs(RUN + "/net", exist_ok=True)
        with open(RUN + "/setup", "w") as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            self.mount()
            self.network()
            self.clean()
            self.id = f"{os.getpid()}-{int(time.time())}"
            self.home = f"{TOP}/s/{self.id}"
            os.makedirs(self.home)
            self.alive = open(f"{self.home}/lock", "w")
            fcntl.flock(self.alive, fcntl.LOCK_EX)
        self.group = f"{CGROUP}/odgra-{self.id}"
        try:
            with open(f"{CGROUP}/cgroup.subtree_control", "w") as f:
                f.write("+memory +pids")
        except OSError:
            pass
        os.makedirs(self.group)
        try:
            with open(f"{self.group}/cgroup.subtree_control", "w") as f:
                f.write("+memory +pids")
        except OSError:
            pass

    def mount(self):
        os.makedirs(TOP, exist_ok=True)
        if not os.path.ismount(TOP):
            do("mount", "-o", "loop,noatime,compress=lzo", DISK, TOP)

    def network(self):
        if not os.path.exists("/sys/class/net/ogbr0"):
            do("ip", "link", "add", "ogbr0", "type", "bridge")
            do("ip", "addr", "add", f"{NET}.0.1/16", "dev", "ogbr0")
            do("ip", "link", "set", "ogbr0", "up")
        with open("/proc/sys/net/ipv4/ip_forward", "w") as f:
            f.write("1")
        for table, chain, *rule in (
            ("nat", "POSTROUTING", "-s", f"{NET}.0.0/16", "!", "-d", f"{NET}.0.0/16", "-j", "MASQUERADE"),
            ("filter", "FORWARD", "-i", "ogbr0", "!", "-o", "ogbr0", "-j", "ACCEPT"),
            ("filter", "FORWARD", "-o", "ogbr0", "-m", "conntrack", "--ctstate", "RELATED,ESTABLISHED", "-j", "ACCEPT"),
        ):
            t = ("iptables", "-w", "-t", table)
            if subprocess.run([*t, "-C", chain, *rule], capture_output=True).returncode:
                do(*t, "-I", chain, *rule)

    def clean(self):
        """Remove what a session that did not end properly has left."""
        os.makedirs(f"{TOP}/s", exist_ok=True)
        for s in os.listdir(f"{TOP}/s"):
            d = f"{TOP}/s/{s}"
            try:
                with open(f"{d}/lock", "w") as f:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            except OSError:
                pass
            self.wipe(s)

    def wipe(self, s):
        g, d = f"{CGROUP}/odgra-{s}", f"{TOP}/s/{s}"
        if os.path.isdir(g):
            for w in [x for x in os.listdir(g) if os.path.isdir(f"{g}/{x}")]:
                self.stop(f"{g}/{w}")
            os.rmdir(g)
        for x in os.listdir(RUN + "/net"):
            with open(f"{RUN}/net/{x}") as f:
                if f.read() == s:
                    self.unplug(int(x))
        for x in os.listdir(d):
            if x != "lock":
                do("btrfs", "subvolume", "delete", f"{d}/{x}")
        shutil.rmtree(d)

    def stop(self, group):
        with open(f"{group}/cgroup.kill", "w") as f:
            f.write("1")
        for _ in range(500):
            try:
                return os.rmdir(group)
            except OSError:
                time.sleep(0.01)
        raise RuntimeError("a world could not be stopped")

    # Every world has its own network, so two of them can use the same port.
    def plug(self):
        for i in range(2, 65000):
            if i % 256 in (0, 255):
                continue
            try:
                fd = os.open(f"{RUN}/net/{i}", os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                continue
            os.write(fd, self.id.encode())
            os.close(fd)
            break
        n = f"og{i}"
        do("ip", "netns", "add", n)
        do("ip", "link", "add", n, "type", "veth", "peer", "name", "eth0", "netns", n)
        do("ip", "link", "set", n, "master", "ogbr0", "up")
        do("bridge", "link", "set", "dev", n, "isolated", "on")
        for a in (
            ("link", "set", "lo", "up"),
            ("addr", "add", f"{NET}.{i >> 8}.{i & 255}/16", "dev", "eth0"),
            ("link", "set", "eth0", "up"),
            ("route", "add", "default", "via", f"{NET}.0.1"),
        ):
            do("ip", "-n", n, *a)
        return i

    def unplug(self, i):
        subprocess.run(["ip", "link", "del", f"og{i}"], capture_output=True)
        subprocess.run(["ip", "netns", "del", f"og{i}"], capture_output=True)
        os.remove(f"{RUN}/net/{i}")

    def fork(self, snap=None):
        if shutil.disk_usage(TOP).free < 2 << 30:
            raise RuntimeError("the laptop machine has less than 2 GB of disk left")
        with self.lock:
            self.n += 1
            w = f"w{self.n}"
        root, group = f"{self.home}/{w}", f"{self.group}/{w}"
        do("btrfs", "subvolume", "snapshot", f"{self.home}/{snap}" if snap else f"{TOP}/base", root)
        os.mkdir(group)
        for k, v in (("memory.max", str(4 << 30)), ("pids.max", "4096")):
            try:
                with open(f"{group}/{k}", "w") as f:
                    f.write(v)
            except OSError:
                pass
        net = self.plug()
        self.worlds[w] = x = {"root": root, "group": group, "net": net}
        p = self.start(x, ["init", root, f"og{net}"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        x["pid"] = p.stdout.readline().strip().decode()
        if p.stdout.readline().strip() != b"ready":
            self.kill(w)
            raise RuntimeError("the world did not start: " + p.stderr.read().decode()[-300:])
        x["init"] = p
        return {"w": w}

    def start(self, x, args, **kw):
        def join():
            with open(f"{x['group']}/cgroup.procs", "w") as f:
                f.write("0")

        return subprocess.Popen([sys.executable, __file__, *args], preexec_fn=join, **kw)

    def sh(self, w, cmd, ms=60000, stdin=""):
        x, t = self.worlds[w], time.monotonic()
        p = self.start(
            x,
            ["enter", x["pid"], cmd],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        try:
            out, _ = p.communicate(stdin.encode(), timeout=ms / 1000)
        except subprocess.TimeoutExpired:
            self.kill(w)
            raise RuntimeError("world timeout")
        return {
            "code": p.returncode,
            "out": out.decode("utf8", "replace").rstrip("\n"),
            "ms": (time.monotonic() - t) * 1000,
        }

    def save(self, w):
        t = time.monotonic()
        with self.lock:
            self.n += 1
            s = f"c{self.n}"
        do("btrfs", "subvolume", "snapshot", "-r", self.worlds[w]["root"], f"{self.home}/{s}")
        return {"snap": s, "bytes": 0, "ms": (time.monotonic() - t) * 1000}

    # A project arrives as a tar stream and is unpacked by the world itself.
    def feed(self, w, data=None):
        if w not in self.feeds:
            x = self.worlds[w]
            self.feeds[w] = self.start(
                x,
                ["enter", x["pid"], "tar -x --no-same-owner -C /work -f -"],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
        p = self.feeds[w]
        if data:
            p.stdin.write(base64.b64decode(data))
            return {}
        del self.feeds[w]
        _, err = p.communicate()
        if p.returncode:
            raise RuntimeError("unpacking failed: " + err.decode("utf8", "replace")[-300:])
        return {}

    def kill(self, w):
        x = self.worlds.pop(w, None)
        if x:
            self.stop(x["group"])
            self.unplug(x["net"])
            do("btrfs", "subvolume", "delete", x["root"])
        return {}

    def drop(self, snap):
        do("btrfs", "subvolume", "delete", f"{self.home}/{snap}")
        return {}

    def close(self):
        self.wipe(self.id)


def serve():
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    out = threading.Lock()

    def say(o):
        with out:
            sys.stdout.write(json.dumps(o) + "\n")
            sys.stdout.flush()

    try:
        k = Keeper()
    except Exception as e:
        return say({"id": 0, "e": str(e)})
    say({"id": 0, "r": {"ready": True}})

    def one(q):
        try:
            if q["op"] not in ("fork", "sh", "save", "feed", "kill", "drop"):
                raise RuntimeError("no such request")
            say({"id": q["id"], "r": getattr(k, q["op"])(**q["args"])})
        except Exception as e:
            say({"id": q["id"], "e": str(e) if not isinstance(e, KeyError) else "world is gone"})

    ts = []
    for line in sys.stdin:
        q = json.loads(line)
        if q["op"] == "feed":  # pieces must stay in order
            one(q)
            continue
        ts = [t for t in ts if t.is_alive()]
        t = threading.Thread(target=one, args=(q,), daemon=True)
        t.start()
        ts.append(t)
    for t in ts:
        t.join(1)
    for w in list(k.worlds):
        k.kill(w)
    k.close()


if __name__ == "__main__":
    if sys.argv[1:2] == ["init"]:
        init(*sys.argv[2:4])
    elif sys.argv[1:2] == ["enter"]:
        enter(sys.argv[2], sys.argv[3])
    else:
        serve()
