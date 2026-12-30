#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Collect what is needed to judge the newest firmware build and decoders on a real board.

One run per board. It asks the board what it is, runs the checks of the
receiver build that have not yet been run on hardware (captures at a set time,
waiting on a pin, waiting for a signal), then records captures where each of
the newest decoders looks: ANT+ (2457 MHz), Bluetooth Classic (the whole
2.4 GHz band), Bluetooth long range on the three advertising channels, and
LTE downlinks (a scan for carriers, then captures on those it finds).
Afterwards it runs the page's own decoders over the captures with node.

    python tools/hw_collect.py COM7 --label "XIAO ESP32-C5"          (Windows)
    python3 tools/hw_collect.py /dev/ttyACM0 --label "XIAO ESP32-S3"  (Linux; macOS: /dev/cu.usbmodem…)

It writes two kinds of file:

  hardware-log/<label>-collect-<time>.json   replies and counts only. No sender
                                             is named. Safe to commit.
  captures/<label>-<time>-<what>.sigmf       the captures themselves, and
  captures/<label>-<time>-<what>-kept.sigmf  the ones in which something was
                                             found. These hold whatever was on
                                             the air, other people's devices
                                             included: send them privately, do
                                             not commit them (captures/ is in
                                             .gitignore). They open in the page
                                             with Replay.

Useful to have on while it runs, if you have them: a heart-rate strap or bike
sensor (ANT+), headphones or a speaker playing over Bluetooth (Classic).

    --only firmware,ant,bt,coded,lte   do some parts only
    --lte 1960,2145                    LTE carriers to record, in whole MHz, in place of the scan
    --scale 0.5                        half as many captures (2: twice as many)
    --no-decode                        do not run node afterwards
    --pin 5                            the spare pin the firmware checks use (default: the first the board lists)

The firmware checks wait on one spare pin and put a 0.2 ms pulse on it: leave
that pin unconnected, or name another with --pin.

Needs pyserial (python -m pip install pyserial) and, for the decoding, node 18
or later. Close the web page first: one program per port. A run takes about
five minutes. Nothing is written to the board.
"""
import argparse, io, json, pathlib, platform, re, shutil, subprocess, sys, tarfile, time, zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from hw_baseline import Link  # noqa: E402  (the same port handling as the baseline replay)

RATE_CODES = [80000000, 40000000, 20000000, 10000000, 8000000, 4000000, 16000000, 32000000, 10666667, 6400000]
N = 16380
BAUDS = (2000000, 921600, 1000000)      # the rates a board's UART may run at; the same ones the page tries
# LTE downlink bands a 1.85 to 2.75 GHz receiver can reach: 3 (Europe, Asia), 2/25 (Americas), 1 and 66 (2.1 GHz), 40, and 7/38/41 (2.5 to 2.7 GHz)
LTE_BANDS = [(1805, 1880), (1930, 1995), (2110, 2200), (2300, 2400), (2496, 2690)]
PARTS = ("firmware", "ant", "bt", "coded", "lte")


class Board:
    """The conversation with one board: identity, tuning, captures."""

    def __init__(self, link):
        self.link, self.caps, self.rates, self.freq, self.meta = link, set(), [], None, False
        self.captures_ok = self.captures_bad = 0

    def ask(self, cmd, timeout=None):
        self.link.send(cmd)
        reply = self.link.line(timeout)
        if reply.startswith("ERR"):
            self.link.sync()
        return reply

    def identify(self):
        out = {"info": self.ask("INFO")}
        caps = self.ask("CAPS")
        self.caps = set(caps.split()[1:])
        out["caps"] = sorted(self.caps)
        for cap, cmd, key in (("VERSION", "VERSION?", "version"), ("RXLIMITS", "LIMITS?", "limits"), ("XW_HEALTH", "XW_HEALTH?", "health")):
            if cap in self.caps:
                reply = self.ask(cmd)
                try:
                    out[key] = json.loads(reply.split(" ", 1)[1])
                except (IndexError, ValueError):
                    out[key] = reply
        if "XW_LABEL" in self.caps:
            out["stored_label"] = self.ask("XW_LABEL?")
        for cmd in ("TRANSPORT?", "RANGE?"):
            try:
                out[cmd] = self.ask(cmd)
            except TimeoutError:
                out[cmd] = "(no reply)"
                self.link.sync()
        limits = out.get("limits")
        if isinstance(limits, dict) and limits.get("rates"):
            self.rates = sorted(r for r in limits["rates"] if r in RATE_CODES)
        else:  # builds without LIMITS? say it in CAPS
            self.rates = sorted({80000000} | ({40000000} if "RX40" in self.caps else set()) | ({16000000} if "RX16" in self.caps else set()))
        if "GAIN" in self.caps:
            self.ask("GAIN HARDWARE")
        if "XW_META" in self.caps:
            self.meta = self.ask("XW_META ON") == "OK"
        return out

    def tune(self, mhz):
        if self.freq != mhz:
            if self.ask(f"FREQ {mhz}") != "OK":
                raise ValueError(f"FREQ {mhz} was refused")
            self.freq = mhz

    def read_capture(self, first_line, n):
        """The DATA line and the samples after it -> (bytes, header fields) or raises."""
        m = re.match(r"^DATA (\d+) ([0-9a-fA-F]{1,8}) (\d+)(?: XW([12]) (\d+) (\d+) (\d+) (\d+) (\d+)(?: (\d+))?)?$", first_line)
        if not m or int(m.group(1)) != n:
            raise ValueError(f"unexpected capture header: {first_line[:60]}")
        data = self.link.read_exact(n * 2, timeout=6.0)
        if zlib.crc32(data) & 0xFFFFFFFF != int(m.group(2), 16):
            raise ValueError("capture CRC mismatch")
        head = {"capture_us": int(m.group(3))}
        if m.group(4):
            head["board_time_us"] = int(m.group(5))
            head["gain_used"] = {"first": int(m.group(6)), "min": int(m.group(7)), "max": int(m.group(8)), "changes": int(m.group(9))}
        return data, head

    def capture(self, rate, n=N):
        """One 8-bit capture at the tuned frequency -> (bytes, header fields), or None after three failed tries."""
        for _ in range(3):
            try:
                self.link.send(f"CAP16 {n} {RATE_CODES.index(rate)}")
                data, head = self.read_capture(self.link.line(5.0), n)
                self.captures_ok += 1
                return data, head
            except (TimeoutError, ValueError):
                self.captures_bad += 1
                self.link.sync()
                if self.meta:
                    self.ask("XW_META ON")
        return None


class Recording:
    """One .sigmf archive in the page's own format: ci8, one captures[] entry per capture, one sample rate."""

    def __init__(self, rate, label, board):
        self.rate, self.label, self.board, self.entries, self.data = rate, label, board, [], bytearray()

    def add(self, raw, mhz, purpose, head):
        # the page shows I as sent and Q with its sign turned (ESP-SDR's convention); a recording holds what the page shows
        out = bytearray(raw)
        for k in range(1, len(out), 2):
            q = out[k] - 256 if out[k] >= 128 else out[k]
            out[k] = min(127, -q) & 0xFF
        entry = {"core:sample_start": len(self.data) // 2, "core:frequency": mhz * 1e6, "core:datetime": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z",
                 "espsdr:gain_mode": "HARDWARE", "espsdr:capture_us": head.get("capture_us"), "espsdr:purpose": purpose}
        if "gain_used" in head:
            entry["espsdr:gain_used"] = head["gain_used"]
            entry["espsdr:board_time_us"] = head["board_time_us"]
        self.entries.append(entry)
        self.data += out

    def save(self, path):
        meta = {"global": {"core:datatype": "ci8", "core:sample_rate": self.rate, "core:version": "1.0.0", "core:recorder": "yet-another-esp32-sdr tools/hw_collect.py",
                           "core:description": f"yet-another-esp32-sdr collection: {len(self.entries)} captures of {N} samples with gaps between them (one SigMF capture entry per capture)",
                           "espsdr:bits": 8, "espsdr:label": self.label, "espsdr:board": self.board},
                "captures": self.entries, "annotations": []}
        stem = path.name[:-len(".sigmf")]
        with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as tar:
            for name, body in ((stem + ".sigmf-meta", json.dumps(meta, indent=1).encode()), (stem + ".sigmf-data", bytes(self.data))):
                info = tarfile.TarInfo(name)
                info.size, info.mtime, info.mode = len(body), int(time.time()), 0o644
                tar.addfile(info, io.BytesIO(body))
        return path


def lowest(rates, unit, at_least):
    ok = [r for r in rates if r % unit == 0 and r >= at_least]
    return min(ok) if ok else None


def firmware_checks(board, pin=None):
    """The receiver build's commands that have not run on hardware: each is tried once and its reply kept."""
    out, rate = [], max(board.rates)

    def row(what, sent, ok, reply, note=""):
        out.append({"what": what, "sent": sent, "ok": ok, "reply": reply, "note": note})

    if "XW_META" in board.caps:
        try:
            t0 = time.monotonic()
            reply = board.ask("XW_TIME?")
            row("the board's clock", "XW_TIME?", bool(re.match(r"^XW_TIME \d+$", reply)), reply, f"answered in {(time.monotonic() - t0) * 1000:.1f} ms")
        except TimeoutError as e:
            row("the board's clock", "XW_TIME?", False, "", str(e))
            board.link.sync()
    if "XW_WHEN" not in board.caps:
        row("captures at a set time (XW_WHEN)", "", None, "", "skipped: CAPS does not list XW_WHEN (this is not the newest receiver build)")
    else:
        # a capture 60 ms from now on the board's clock: it should start within a few hundred microseconds of the time asked for
        lags = []
        try:
            for _ in range(8):
                now = int(board.ask("XW_TIME?").split()[1])
                at = now + 60000
                board.link.send(f"XW_AT {at} {N} {RATE_CODES.index(rate)} 16")
                _, head = board.read_capture(board.link.line(6.0), N)
                if "board_time_us" in head:
                    lags.append(head["board_time_us"] - head["capture_us"] - at)
            lags.sort()
            ok = bool(lags) and -2000 <= lags[len(lags) // 2] <= 5000
            row("captures at a set time", "XW_AT <now + 60 ms> … (8 times)", ok if lags else None, f"began {lags} µs after the time asked for" if lags else "captured, but without capture details there is no finish time to compare",
                "the middle value is the receiver's own start-up delay; the page learns it and takes it off")
        except (TimeoutError, ValueError, IndexError) as e:
            row("captures at a set time", "XW_AT …", False, "", str(e))
            board.link.sync()
        # waiting on a pin with nothing connected: it should give up at its time limit and say so
        pins = []
        try:
            pins = [int(p.split(":")[0]) for p in board.ask("GPIO?").split()[1:]] if "GPIO" in board.caps else []
        except (TimeoutError, ValueError):
            board.link.sync()
        if pin is not None:
            pins = [pin] if pin in pins else []
        if not pins:
            row("waiting for an edge on a pin", "", None, "", "skipped: the board lists no spare pin" if pin is None else f"skipped: pin {pin} is not among the board's spare pins")
        else:
            for cmd, what in ((f"XW_EDGE {pins[0]} R 300", "waiting for an edge on a pin"), (f"XW_TRIG {pins[0]} R 300 {N} {RATE_CODES.index(rate)} 16", "a capture started by a pin")):
                try:
                    t0 = time.monotonic()
                    reply = board.ask(cmd, 3.0)
                    took = (time.monotonic() - t0) * 1000
                    if reply.startswith("DATA"):  # the pin saw an edge by itself: read the capture and the line after it
                        board.read_capture(reply, N)
                        reply = "captured; " + board.link.line(2.0)
                    row(what, cmd, reply.endswith("TIMEOUT") and 250 <= took <= 900, reply, f"{took:.0f} ms; with nothing on pin {pins[0]} the right answer is TIMEOUT after about 300 ms. An edge means the pin is floating and picking something up: also worth knowing")
                except (TimeoutError, ValueError) as e:
                    row(what, cmd, False, "", str(e))
                    board.link.sync()
            try:
                reply = board.ask(f"XW_PULSE {pins[0]} 200")
                row("a pulse on a pin", f"XW_PULSE {pins[0]} 200", bool(re.match(r"^XW_PULSE \d+$", reply)), reply, "the pin is given back as it was afterwards")
            except TimeoutError as e:
                row("a pulse on a pin", f"XW_PULSE {pins[0]} 200", False, "", str(e))
                board.link.sync()
            try:
                row("pins as they were", "GPIO?", None, board.ask("GPIO?"), "should read as before the pin commands")
            except TimeoutError:
                board.link.sync()
    if "XW_GATE" in board.caps:
        # a level no sample can reach: the wait must end at its time limit, having looked many times
        cmd = f"XW_GATE {N} {RATE_CODES.index(rate)} 16 400 MAG 1023 1"
        try:
            t0 = time.monotonic()
            reply = board.ask(cmd, 4.0)
            m = re.match(r"^XW_GATE TIMEOUT (\d+) (\d+) (\d+) (\d+)$", reply)
            row("waiting for a signal: the time limit", cmd, bool(m), reply, f"{(time.monotonic() - t0) * 1000:.0f} ms" + (f"; {m.group(1)} captures looked at, so the board was listening {int(m.group(1)) * N / rate / 0.4 * 100:.0f}% of the time" if m else ""))
        except TimeoutError as e:
            row("waiting for a signal: the time limit", cmd, False, "", str(e))
            board.link.sync()
        # a level any sample reaches: an immediate hit and a capture
        cmd = f"XW_GATE {N} {RATE_CODES.index(rate)} 16 400 MAG 0 1"
        try:
            reply = board.ask(cmd, 4.0)
            ok = reply.startswith("XW_GATE HIT")
            if ok:
                board.read_capture(board.link.line(5.0), N)
            row("waiting for a signal: a hit", cmd, ok, reply, "followed by a capture with a good CRC" if ok else "")
        except (TimeoutError, ValueError) as e:
            row("waiting for a signal: a hit", cmd, False, "", str(e))
            board.link.sync()
    if board.meta:
        board.ask("XW_META ON")
    return out


def plan(board, parts, scale, lte_given):
    """What to record: [(file suffix, rate, [(MHz to tune, purpose, how many captures)])]."""
    count = lambda n: max(4, round(n * scale))
    jobs, skipped = [], []
    if "ant" in parts:
        rate = lowest(board.rates, 4e6, 5.8e6)       # 2457 MHz, tuned 2 MHz above so the chip's DC spike stays out of the channel
        jobs.append(("ant", rate, [(2459, "ant", count(150))])) if rate else skipped.append("ANT+: no rate that divides to 4 MS/s")
    if "bt" in parts:
        rate = lowest(board.rates, 4e6, 14e6)        # as many of the 79 channels as one long window allows
        jobs.append(("bt", rate, [(mhz, "bt-classic", count(40)) for mhz in (2409, 2423, 2437, 2451, 2465, 2474)])) if rate else skipped.append("Bluetooth Classic: no rate of 16 MS/s or more that divides to 4 MS/s")
    if "coded" in parts:
        # a long-range packet lasts 1.2 to 1.6 ms: the longest window that still holds the channel. At 4 MS/s the board is tuned 1 MHz above the channel, otherwise 2
        rate, off = (4000000, 1) if 4000000 in board.rates else (lowest(board.rates, 4e6, 6e6), 2)
        jobs.append(("coded", rate, [(mhz + off, "ble-coded", count(60)) for mhz in (2402, 2426, 2480)])) if rate else skipped.append("BLE long range: no rate that divides to 4 MS/s")
    return jobs, skipped


def record(board, jobs, label, info, out_dir, stem, say):
    files = []
    for suffix, rate, stops in jobs:
        rec, t0 = Recording(rate, label, info), time.monotonic()
        for mhz, purpose, n in stops:
            try:
                board.tune(mhz)
            except (ValueError, TimeoutError) as e:
                say(f"skip  {purpose} at {mhz} MHz: {e}")
                board.link.sync()
                continue
            for _ in range(n):
                got = board.capture(rate)
                if got:
                    rec.add(got[0], mhz, purpose, got[1])
        if not rec.entries:
            say(f"FAIL  {suffix}: no capture came back whole")
            continue
        path = rec.save(out_dir / f"{stem}-{suffix}.sigmf")
        files.append(path)
        say(f"ok    {suffix:<9} {len(rec.entries)} captures at {rate / 1e6:g} MS/s ({N / rate * 1000:.2f} ms each) in {time.monotonic() - t0:.0f} s -> {path.name}")
    return files


def run_node(node, args):
    try:
        r = subprocess.run([node, str(ROOT / "tools" / "decode_recording.mjs"), *map(str, args)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
        return r.returncode, r.stdout, r.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, "", str(e)


def decode(node, path, say, extra=()):
    """Decode one recording with node -> its summary (counts only), and write the smaller recording beside it."""
    summary, kept = path.with_suffix(".summary.json"), path.with_name(path.name[:-len(".sigmf")] + "-kept.sigmf")
    code, out, err = run_node(node, [path, "--json", summary, "--keep", kept, *extra])
    for line in out.splitlines():
        say("      " + line)
    if code != 0:
        say(f"FAIL  decoding {path.name}: {err.strip()[:300]}")
        return None, None
    data = json.loads(summary.read_text(encoding="utf-8"))
    summary.unlink()
    return data["recordings"][0], kept


class FakeLink:
    """A board that is not there, for --selftest: answers the commands this script sends, with noise for samples."""

    def __init__(self):
        import random
        self.r, self.lines, self.payload, self.t0, self.dtr, self.meta = random.Random(7), [], b"", time.monotonic(), False, False
        self.s = type("S", (), {"baudrate": 2000000})()

    def now(self):
        return int((time.monotonic() - self.t0) * 1e6) + 5_000_000

    def send(self, text):
        for cmd in filter(None, text.split("\n")):
            w = cmd.split()
            if w[0] == "SYNC":
                self.lines.append(cmd)
            elif cmd == "INFO":
                self.meta = False
                self.lines.append("C5SDR 6 burst 16380")
            elif cmd == "CAPS":
                self.lines.append("CAPS VERSION GPIO RXLIMITS GAIN HWAGC IQ8 XW_META XW_HEALTH XW_LABEL XW_GATE XW_WHEN")
            elif cmd == "VERSION?":
                self.lines.append('VERSION {"revision":"0000000000000000000000000000000000000000","build_date":"2026-12-29","build_timestamp":"2026-12-29T18:42:35Z","profile":"selftest"}')
            elif cmd == "LIMITS?":
                self.lines.append('LIMITS {"gain":[0,60,1],"bandwidth":[14,62,1,0],"rates":[80000000,40000000,20000000,10000000,8000000,4000000],"bits":[8,10]}')
            elif cmd == "XW_HEALTH?":
                self.lines.append('XW_HEALTH {"v":1,"reset":"power-on","reset_code":1,"uptime_ms":5000,"temp_c":41.5,"heap_free":200000,"heap_min":190000,"captures_sent":0,"send_failures":0,"label":"selftest"}')
            elif cmd == "XW_LABEL?":
                self.lines.append("XW_LABEL selftest")
            elif cmd in ("TRANSPORT?", "RANGE?"):
                self.lines.append(w[0][:-1] + " selftest")
            elif cmd == "GPIO?":
                self.lines.append("GPIO 4:Z 5:Z")
            elif cmd == "XW_TIME?":
                self.lines.append(f"XW_TIME {self.now()}")
            elif w[0] == "XW_META":
                self.meta = True
                self.lines.append("OK")
            elif w[0] in ("FREQ", "GAIN", "RELEASE"):
                self.lines.append("OK")
            elif w[0] in ("CAP16", "XW_AT"):
                n, done = int(w[1] if w[0] == "CAP16" else w[2]), self.now()
                if w[0] == "XW_AT":
                    done = int(w[1]) + 180 + 205
                self.data(n, done)
            elif w[0] in ("XW_EDGE", "XW_TRIG"):
                self.lines.append(w[0] + " TIMEOUT")
                self.wait = 0.3
            elif w[0] == "XW_PULSE":
                self.lines.append(f"XW_PULSE {self.now()}")
            elif w[0] == "XW_GATE":
                if w[6] == "0":
                    self.lines.append(f"XW_GATE HIT 1 300 {int(w[1]) // 4} 90")
                    self.data(int(w[1]), self.now())
                else:
                    self.lines.append("XW_GATE TIMEOUT 1500 400000 0 90")
            else:
                self.lines.append("ERR unknown")

    wait = 0.0

    def data(self, n, done):
        body = bytes((self.r.getrandbits(5) - 16) & 0xFF for _ in range(n * 2))      # noise, a few counts either way
        self.lines.append(f"DATA {n} {zlib.crc32(body) & 0xFFFFFFFF:08x} 205" + (f" XW2 {done} 40 38 41 3 12" if self.meta else ""))
        self.payload = body

    def line(self, timeout=None):
        if self.wait:
            time.sleep(self.wait)
            self.wait = 0.0
        if not self.lines:
            raise TimeoutError("no complete line")
        return self.lines.pop(0)

    def read_exact(self, n, timeout=None):
        body, self.payload = self.payload[:n], b""
        return body

    def sync(self, tries=3):
        self.lines.clear()
        return "0"

    def sync_any(self):
        return self.sync()


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("port", nargs="?")
    ap.add_argument("--label", default="", help='which board this is, e.g. "XIAO ESP32-C5"')
    ap.add_argument("--only", default=",".join(PARTS), help="parts to run, comma-separated: " + ", ".join(PARTS))
    ap.add_argument("--lte", default="", help="LTE carriers to record, whole MHz, comma-separated (default: scan for them)")
    ap.add_argument("--scale", type=float, default=1.0, help="more or fewer captures (default 1)")
    ap.add_argument("--pin", type=int, default=None, help="the spare pin the firmware checks wait on and pulse (default: the first the board lists). Leave it unconnected")
    ap.add_argument("--baud", type=int, default=None, help="the serial rate, for a board behind a USB-to-serial chip (default: 2000000, then 921600 and 1000000 are tried)")
    ap.add_argument("--out", default=str(ROOT / "captures"), help="where the captures go (default: captures/, which git ignores)")
    ap.add_argument("--log", default=str(ROOT / "hardware-log"), help="where the report goes (default: hardware-log/)")
    ap.add_argument("--no-decode", action="store_true", help="do not run node over the captures afterwards")
    ap.add_argument("--selftest", action="store_true", help="run against a made-up board, to check this script and its files")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):      # a console that cannot show a character prints a stand-in for it, and carries on
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    parts = [p.strip() for p in a.only.split(",") if p.strip()]
    bad = [p for p in parts if p not in PARTS]
    if bad:
        sys.exit(f"--only: unknown part {bad[0]} (parts are {', '.join(PARTS)})")
    if a.selftest:
        link, a.label, a.scale = FakeLink(), a.label or "selftest", min(a.scale, 0.05)
    else:
        if not a.port:
            sys.exit('which port?  e.g.  python tools/hw_collect.py COM7 --label "XIAO ESP32-C5"')
        # A board on its own USB answers at any rate. One behind a USB-to-serial chip (a Heltec V3 or V2) answers only at
        # the rate its firmware's UART runs at: ESP-SDR's 2 Mbaud, this project's bridge builds' 921600, or 1 Mbaud.
        link = None
        for baud in ([a.baud] if a.baud else BAUDS):
            try:
                link = Link(a.port, baud)
            except ImportError:
                sys.exit("pyserial is not installed:  python -m pip install pyserial")
            except Exception as e:  # serial.SerialException: port missing, busy, no permission, or a rate the serial chip refuses
                if a.baud or baud == BAUDS[0]:
                    sys.exit(f"could not open {a.port}: {e}\n(close the web page and any serial monitor first: one program per port)")
                print(f"note  {a.port} would not open at {baud} baud: {e}")
                link = None
                continue
            try:
                link.sync_any()
                if baud != BAUDS[0]:
                    print(f"note  the board answers at {baud} baud (through a USB-to-serial chip): a full capture takes about {N * 2 * 10 / baud:.2f} s to arrive")
                break
            except TimeoutError:
                link.s.close()
                link = None
        if link is None:
            sys.exit(f"FAIL  the port opened, but nothing on it speaks ESP-SDR at {a.baud or ', '.join(map(str, BAUDS))} baud. To see what it does say:  python tools/hw_baseline.py {a.port} --probe")
    say = print
    node = None if a.no_decode else shutil.which("node")
    if not node and not a.no_decode:
        say("note  node was not found: the captures will be recorded but not decoded here. Send the files in captures/ and they can be decoded later.")
    try:
        link.sync_any()
    except TimeoutError:
        sys.exit(f"FAIL  the port opened, but nothing on it speaks ESP-SDR. To see what it does say:  python tools/hw_baseline.py {a.port} --probe")
    board = Board(link)
    identity = board.identify()
    version = identity.get("version") if isinstance(identity.get("version"), dict) else {}
    say(f"board {identity['info']} · build {str(version.get('revision', '?'))[:12]} of {version.get('build_date', '?')} · rates {', '.join(f'{r / 1e6:g}' for r in board.rates)} MS/s")
    newest = [w for w in ("XW_META", "XW_HEALTH", "XW_LABEL", "XW_GATE", "XW_WHEN") if w in board.caps]
    say(f"      this project's additions listed by the board: {' '.join(newest) or 'none (stock ESP-SDR: the firmware checks are skipped, the captures are not)'}")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    slug = re.sub(r"[^a-z0-9]+", "-", a.label.lower()).strip("-") or "board"
    out_dir, log_dir = pathlib.Path(a.out), pathlib.Path(a.log)
    out_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)
    stem = f"{slug}-{stamp}"
    report = {"kind": "ya-esp32-sdr-collect", "format": 1, "addresses": "none", "label": a.label, "when": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
              "host": {"os": platform.platform(), "python": platform.python_version(), "node": None}, "dtr_asserted": getattr(link, "dtr", False), "baud": link.s.baudrate,
              "board": identity, "firmware": None, "skipped": [], "decoders": [], "lte_scan": None, "captures": None, "private_files": []}
    if node:
        try:
            report["host"]["node"] = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=20).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            pass

    if "firmware" in parts:
        report["firmware"] = firmware_checks(board, a.pin)
        mark = {True: "ok  ", False: "FAIL", None: "info"}
        for r in report["firmware"]:
            say(f"{mark[r['ok']]}  {r['what']}: {r['reply'][:90]}" + (f"   ({r['note']})" if r["note"] and r["ok"] is not True else ""))

    jobs, report["skipped"] = plan(board, parts, a.scale, a.lte)
    for s in report["skipped"]:
        say("skip  " + s)
    files = record(board, jobs, a.label, identity["info"], out_dir, stem, say)

    def decode_all(paths, extra=()):
        for path in paths:
            report["private_files"].append(path.name)
            if not node:
                continue
            summary, kept = decode(node, path, say, extra)
            if summary:
                report["decoders"].append(summary)
                report["private_files"].append(kept.name)
        return report["decoders"]

    decode_all(files)

    if "lte" in parts:
        count = lambda n: max(4, round(n * a.scale))
        carriers = [int(x) for x in a.lte.split(",") if x.strip()]
        wide = lowest(board.rates, 2e6, 16e6)
        if not carriers and wide and node:
            # a scan: every band in steps a little narrower than the span, several captures a step (the sync signals are
            # in about one 1 ms capture in five). node then looks for a carrier anywhere in each span.
            step = int(wide / 1e6) - 2
            stops = [(mhz, "lte", count(12)) for lo, hi in LTE_BANDS for mhz in range(lo + step // 2, hi + step // 2, step)]
            say(f"      LTE scan: {len(stops)} tunings from {LTE_BANDS[0][0]} to {LTE_BANDS[-1][1]} MHz …")
            scan = record(board, [("lte-scan", wide, stops)], a.label, identity["info"], out_dir, stem, say)
            for path in scan:
                report["private_files"].append(path.name)
                summary, kept = decode(node, path, say, ["--search-khz", str(int(wide / 2e3) - 600)])
                if summary:
                    report["lte_scan"] = summary
                    report["private_files"].append(kept.name)
                    seen = {}
                    for g in summary["groups"]:
                        for c in g.get("cells", []):
                            seen[round(c["carrierMHz"])] = max(seen.get(round(c["carrierMHz"]), 0), c["seen"])
                    carriers = [mhz for mhz, _ in sorted(seen.items(), key=lambda kv: -kv[1])[:4]]
            say(f"      LTE carriers found: {', '.join(map(str, carriers)) + ' MHz' if carriers else 'none. If there is LTE here, give its frequencies with --lte'}")
        elif not carriers:
            say("skip  LTE scan: it needs node to find the carriers. Give frequencies with --lte to record without it")
        rate = lowest(board.rates, 2e6, 3e6)
        if carriers and rate:
            decode_all(record(board, [("lte", rate, [(mhz, "lte", count(40)) for mhz in carriers])], a.label, identity["info"], out_dir, stem, say))

    try:
        link.send("RELEASE")
        link.line()
    except TimeoutError:
        pass
    report["captures"] = {"whole": board.captures_ok, "damaged_or_timed_out": board.captures_bad}
    out = log_dir / f"{slug}-collect-{stamp}.json"
    out.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    say(f"\n{board.captures_ok} captures, {board.captures_bad} damaged or timed out")
    say(f"report (replies and counts only, safe to commit):  {out}")
    if report["private_files"]:
        say(f"captures (whatever was on the air: send privately, do not commit):  {out_dir}{'/' if not str(out_dir).endswith('/') else ''}{stem}-*")
        kept = [f for f in report["private_files"] if f.endswith("-kept.sigmf")]
        if kept:
            say("the -kept files hold only the captures in which something was found, and are the ones worth sending")
    failed = [r for r in (report["firmware"] or []) if r["ok"] is False]
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
