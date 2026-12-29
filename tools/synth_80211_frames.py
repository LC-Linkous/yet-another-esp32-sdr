#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Synthetic Wi-Fi OFDM frames with contents, for the decoders that read past the first header:

  legacy   6 Mbit/s frames carrying a real MAC frame (beacon, probe response, data) with its FCS:
           scrambled, convolutionally coded, interleaved, BPSK
  ht       802.11n mixed format: L-SIG, then HT-SIG (two symbols, BPSK turned 90 degrees) with its CRC
  vht      802.11ac: L-SIG, then VHT-SIG-A (one ordinary BPSK symbol, one turned 90 degrees) with its CRC

Written from IEEE 802.11-2020 clauses 17, 19 and 21, independently of the JavaScript decoder
(web/js/decode/ieee80211g.js), and reusing the preamble of tools/synth_80211g.py. What follows the
HT and VHT signal fields is filler: nothing decodes it.

  python3 tools/synth_80211_frames.py            # writes fixtures/wifiofdm_frames_15db.{sigmf,expected.json}
"""
import argparse, io, json, tarfile, zlib
from pathlib import Path
import numpy as np
from synth_80211g import (FS, BURST, NFFT, WIFI, DATA_SC, PILOTS, PILOT_VAL, PERM, sc2bin, conv_encode,
                          ofdm_symbol, stf_time, ltf_time, frame, pilot_polarity, airtime_us)

POL = pilot_polarity()


def bpsk_symbol(coded48, n, turned=False):
    """One symbol of 48 coded bits, interleaved, on the data subcarriers. n: its index after SIGNAL (pilot polarity n+1)."""
    il = [0] * 48
    for k in range(48):
        il[PERM[k]] = coded48[k]
    f = np.zeros(NFFT, complex)
    for i, m in enumerate(DATA_SC):
        f[sc2bin(m)] = (2 * il[i] - 1) * (1j if turned else 1)
    for m in PILOTS:
        f[sc2bin(m)] = PILOT_VAL[m] * POL[(n + 1) % 127]
    return ofdm_symbol(f)


def scramble(bits, seed):
    """x^7 + x^4 + 1 (17.3.5.5). seed: the 7-bit starting state, never zero."""
    s, out = seed & 0x7F, []
    for b in bits:
        fb = ((s >> 6) ^ (s >> 3)) & 1
        s = ((s << 1) | fb) & 0x7F
        out.append(b ^ fb)
    return out


def data_field(psdu, seed):
    """The DATA field at 6 Mbit/s: SERVICE (16 zeros), the PSDU, 6 tail zeros, padding; scrambled; tail forced back to zero."""
    bits = [0] * 16
    for byte in psdu:
        bits += [(byte >> i) & 1 for i in range(8)]
    tail_at = len(bits)
    bits += [0] * 6
    nsym = -(-len(bits) // 24)
    bits += [0] * (nsym * 24 - len(bits))
    sc = scramble(bits, seed)
    for i in range(6):
        sc[tail_at + i] = 0
    coded = conv_encode(sc)
    return np.concatenate([bpsk_symbol(coded[48 * n:48 * n + 48], n) for n in range(nsym)])


# ---- every legacy rate (17.3.5): modulation, coding rate, puncturing, the two-step interleaver ----
MODES = {6: (1, 1, 2), 9: (1, 3, 4), 12: (2, 1, 2), 18: (2, 3, 4), 24: (4, 1, 2), 36: (4, 3, 4), 48: (6, 2, 3), 54: (6, 3, 4)}   # bits per subcarrier, coding rate
GRAY = {1: [-1, 1], 2: [-3, -1, 3, 1], 3: [-7, -5, -1, -3, 7, 5, 1, 3]}       # index: the axis's bits, first bit most significant
KMOD = {1: 1.0, 2: 1 / np.sqrt(2), 4: 1 / np.sqrt(10), 6: 1 / np.sqrt(42)}


def puncture(coded, num, den):
    """From the rate-1/2 stream A1 B1 A2 B2 ...: 2/3 drops every second B; 3/4 drops B2 and A3 of every three pairs."""
    if (num, den) == (1, 2):
        return coded
    keep = [1, 1, 1, 0] if (num, den) == (2, 3) else [1, 1, 1, 0, 0, 1]
    return [c for i, c in enumerate(coded) if keep[i % len(keep)]]


def interleave(bits, nbpsc):
    n = 48 * nbpsc
    sdiv = max(nbpsc // 2, 1)
    out = [0] * n
    for k in range(n):
        i = (n // 16) * (k % 16) + k // 16
        j = sdiv * (i // sdiv) + (i + n - (16 * i) // n) % sdiv
        out[j] = bits[k]
    return out


def qam_symbol(bits, nbpsc, n):
    """One data symbol: 48 * nbpsc interleaved bits onto the data subcarriers; the first half of each group is I, the second Q."""
    f = np.zeros(NFFT, complex)
    half = max(nbpsc // 2, 1)
    for i, m in enumerate(DATA_SC):
        g = bits[i * nbpsc:(i + 1) * nbpsc]
        if nbpsc == 1:
            v = 2 * g[0] - 1
        else:
            ival = GRAY[half][int("".join(map(str, g[:half])), 2)] if half > 1 else 2 * g[0] - 1
            qval = GRAY[half][int("".join(map(str, g[half:])), 2)] if half > 1 else 2 * g[1] - 1
            v = (ival + 1j * qval) * KMOD[nbpsc]
        f[sc2bin(m)] = v
    for m in PILOTS:
        f[sc2bin(m)] = PILOT_VAL[m] * POL[(n + 1) % 127]
    return ofdm_symbol(f)


def data_field_rate(psdu, seed, rate):
    nbpsc, num, den = MODES[rate]
    ndbps = 48 * nbpsc * num // den
    bits = [0] * 16
    for byte in psdu:
        bits += [(byte >> i) & 1 for i in range(8)]
    tail_at = len(bits)
    bits += [0] * 6
    nsym = -(-len(bits) // ndbps)
    bits += [0] * (nsym * ndbps - len(bits))
    sc = scramble(bits, seed)
    for i in range(6):
        sc[tail_at + i] = 0
    coded = puncture(conv_encode(sc), num, den)
    ncbps = 48 * nbpsc
    return np.concatenate([qam_symbol(interleave(coded[ncbps * n:ncbps * (n + 1)], nbpsc), nbpsc, n) for n in range(nsym)])


def with_fcs(mpdu):
    return bytes(mpdu) + zlib.crc32(bytes(mpdu)).to_bytes(4, "little")


def mac(b):
    return bytes(int(x, 16) for x in b.split(":"))


def beacon(ssid, bssid, subtype=8, dest="ff:ff:ff:ff:ff:ff"):
    hdr = bytes([subtype << 4, 0, 0, 0]) + mac(dest) + mac(bssid) + mac(bssid) + bytes([0x10, 0x00])
    body = bytes(8) + (100).to_bytes(2, "little") + (0x0431).to_bytes(2, "little")
    tags = bytes([0, len(ssid)]) + ssid.encode() + bytes([1, 4, 0x8C, 0x12, 0x98, 0x24]) + bytes([3, 1, 6])
    return with_fcs(hdr + body + tags)


def data_frame(rng, n, a1, a2):
    hdr = bytes([0x08, 0x01, 0x2C, 0x00]) + mac(a1) + mac(a2) + mac(a1) + bytes([0x20, 0x00])
    return with_fcs(hdr + bytes(rng.integers(0, 256, n, dtype=np.uint8)))


def crc8(bits):
    """HT-SIG / VHT-SIG-A CRC (19.3.9.4.4): x^8 + x^2 + x + 1 from all ones, inverted, sent c7 first."""
    reg = 0xFF
    for b in bits:
        fb = ((reg >> 7) & 1) ^ b
        reg = (reg << 1) & 0xFF
        if fb:
            reg ^= 0x07
    reg ^= 0xFF
    return [(reg >> (7 - i)) & 1 for i in range(8)]


# the example in IEEE 802.11-2016, 21.3.10.3: m0..m22 = 1001 1000 0000 0000 0000 011 gives c7..c0 = 0001 1100
assert crc8([int(c) for c in "10011000000000000000011"]) == [0, 0, 0, 1, 1, 1, 0, 0], "the standard's own example"


def lsb(v, n):
    return [(v >> i) & 1 for i in range(n)]


def ht_sig(mcs, cbw40, length, smoothing=1, not_sounding=1, aggregation=0, stbc=0, ldpc=0, short_gi=0, ness=0):
    b = lsb(mcs, 7) + [cbw40] + lsb(length, 16) + [smoothing, not_sounding, 1, aggregation] + lsb(stbc, 2) + [ldpc, short_gi] + lsb(ness, 2)
    return b + crc8(b) + [0] * 6


def vht_sig_a(bw, nsts, mcs, stbc=0, group=0, paid=0, short_gi=0, ldpc=0, beamformed=0):
    a1 = lsb(bw, 2) + [1, stbc] + lsb(group, 6) + lsb(nsts - 1, 3) + lsb(paid, 9) + [0, 1]
    a2 = [short_gi, 0, ldpc, 0] + lsb(mcs, 4) + [beamformed, 1]
    return a1 + a2 + crc8(a1 + a2) + [0] * 6


def filler(rng, nsym, first):
    out = []
    for n in range(nsym):
        f = np.zeros(NFFT, complex)
        for m in range(-28, 29):
            if m:
                f[sc2bin(m)] = (rng.choice([-1, 1]) + 1j * rng.choice([-1, 1])) / np.sqrt(2)
        out.append(ofdm_symbol(f))
    return np.concatenate(out) if out else np.zeros(0, complex)


def l_length_for(us_after_lsig):
    """An L-SIG length at 6 Mbit/s that announces this much airtime after the L-SIG."""
    nsym = -(-us_after_lsig // 4)
    return max(1, (nsym * 24 - 22) // 8)


def make(rng, kind, k, snr_db):
    ch = int(rng.choice(list(WIFI)))
    exp = {"kind": kind, "channel": ch}
    if kind.startswith("rate"):
        rate = int(kind[4:])
        if k % 2 == 0:
            ssid = f"rate-{rate}"; psdu = beacon(ssid, f"02:11:22:33:{rate:02x}:{k:02x}"); exp.update(sub="Beacon", ssid=ssid, addr2=f"02:11:22:33:{rate:02x}:{k:02x}")
        else:
            psdu = data_frame(rng, int(rng.integers(60, 400)), "02:00:00:00:00:02", f"02:de:ad:be:{rate:02x}:{k:02x}"); exp.update(sub="Data", addr2=f"02:de:ad:be:{rate:02x}:{k:02x}")
        seed = int(rng.integers(1, 128))
        wave = np.concatenate([frame(rate, len(psdu)), data_field_rate(psdu, seed, rate)])
        exp.update(rate=rate, length=len(psdu), raw=psdu[:-4].hex(), fcs=int.from_bytes(psdu[-4:], "little"), seed=seed)
    elif kind == "legacy":
        which = k % 3
        if which == 0:
            ssid = f"ya-test-{k:02d}"; psdu = beacon(ssid, f"02:11:22:33:44:{k:02x}"); exp.update(sub="Beacon", ssid=ssid, addr2=f"02:11:22:33:44:{k:02x}")
        elif which == 1:
            ssid = f"probe {k}"; psdu = beacon(ssid, f"02:aa:bb:cc:dd:{k:02x}", subtype=5, dest="02:00:00:00:00:01"); exp.update(sub="Probe resp", ssid=ssid, addr2=f"02:aa:bb:cc:dd:{k:02x}")
        else:
            psdu = data_frame(rng, int(rng.integers(20, 120)), "02:00:00:00:00:02", f"02:de:ad:be:ef:{k:02x}"); exp.update(sub="Data", addr2=f"02:de:ad:be:ef:{k:02x}")
        seed = int(rng.integers(1, 128))
        wave = np.concatenate([frame(6, len(psdu)), data_field(psdu, seed)])
        exp.update(length=len(psdu), raw=psdu[:-4].hex(), fcs=int.from_bytes(psdu[-4:], "little"), seed=seed)
    elif kind == "ht":
        mcs, cbw, ln = int(rng.choice([0, 3, 7, 9, 15, 23])), int(rng.integers(0, 2)), int(rng.integers(40, 4000))
        sgi, agg, ldpc, stbc = int(rng.integers(0, 2)), int(rng.integers(0, 2)), int(rng.integers(0, 2)), int(rng.choice([0, 1]))
        after = 8 + 4 + 4 * (mcs // 8 + 1) + 4 * int(rng.integers(4, 40))            # HT-SIG, HT-STF, HT-LTFs, data
        coded = conv_encode(ht_sig(mcs, cbw, ln, aggregation=agg, stbc=stbc, ldpc=ldpc, short_gi=sgi))
        wave = np.concatenate([frame(6, l_length_for(after)), bpsk_symbol(coded[:48], 0, True), bpsk_symbol(coded[48:], 1, True), filler(rng, after // 4 - 2, 2)])
        exp.update(mcs=mcs, width=40 if cbw else 20, ht_length=ln, short_gi=bool(sgi), aggregation=bool(agg), ldpc=bool(ldpc), stbc=stbc, streams=mcs // 8 + 1)
    else:
        bw, nsts, mcs = int(rng.integers(0, 3)), int(rng.integers(1, 4)), int(rng.integers(0, 10))
        sgi, ldpc, bf = int(rng.integers(0, 2)), int(rng.integers(0, 2)), int(rng.integers(0, 2))
        after = 8 + 4 + 4 * nsts + 4 + 4 * int(rng.integers(4, 40))                 # VHT-SIG-A, VHT-STF, VHT-LTFs, VHT-SIG-B, data
        ll = l_length_for(after); ll += (3 - ll % 3) % 3                             # a VHT frame's L-SIG length is a multiple of 3
        coded = conv_encode(vht_sig_a(bw, nsts, mcs, short_gi=sgi, ldpc=ldpc, beamformed=bf))
        wave = np.concatenate([frame(6, ll), bpsk_symbol(coded[:48], 0, False), bpsk_symbol(coded[48:], 1, True), filler(rng, after // 4 - 2, 2)])
        exp.update(mcs=mcs, width=[20, 40, 80][bw], streams=nsts, short_gi=bool(sgi), ldpc=bool(ldpc), beamformed=bool(bf))
    start = int(rng.integers(600, 1500))
    wave = wave[:BURST - start]
    amp = 0.3
    scale = amp / np.sqrt(np.mean(np.abs(wave[:400]) ** 2))
    sigma = amp * np.sqrt(FS / (18e6 * 10 ** (snr_db / 10)))
    x = (rng.normal(size=BURST) + 1j * rng.normal(size=BURST)) * sigma / np.sqrt(2)
    cfo = rng.uniform(-60e3, 60e3)
    x[start:start + len(wave)] += scale * wave * np.exp(2j * np.pi * cfo / FS * np.arange(len(wave)))
    i8 = np.empty(BURST * 2, dtype=np.int8)
    i8[0::2] = np.clip(np.round(x.real * 128), -128, 127)
    i8[1::2] = np.clip(np.round(x.imag * 128), -128, 127)
    exp["cfo_hz"] = round(cfo)
    return i8, WIFI[ch], exp


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="fixtures/wifiofdm_frames_15db")
    ap.add_argument("--snr", type=float, default=15.0)
    ap.add_argument("--seed", type=int, default=11)
    ap.add_argument("--rates", action="store_true", help="every legacy rate from 9 to 54 Mbit/s with real contents, instead of the default set")
    args = ap.parse_args()
    rng = np.random.default_rng(args.seed)
    kinds = ["legacy"] * 12 + ["ht"] * 8 + ["vht"] * 8
    if args.rates:
        kinds = [f"rate{r}" for r in (6, 9, 12, 18, 24, 36, 48, 54) for _ in range(2)]
    data, captures, expected = [], [], []
    for b, kind in enumerate(kinds):
        i8, center, exp = make(rng, kind, b, args.snr)
        captures.append({"core:sample_start": b * BURST, "core:frequency": center * 1e6, "core:datetime": "2026-01-01T00:00:00Z", "espsdr:capture_us": round(BURST / FS * 1e6)})
        data.append(i8); exp["burst"] = b; expected.append(exp)
    meta = {"global": {"core:datatype": "ci8", "core:sample_rate": FS, "core:version": "1.0.0", "core:recorder": "tools/synth_80211_frames.py",
                       "core:description": f"synthetic Wi-Fi OFDM frames with contents ({'MAC frames at every legacy rate' if args.rates else '6 Mbit/s MAC frames, HT-SIG, VHT-SIG-A'}), {len(kinds)} bursts, {args.snr:g} dB in-band SNR, seed {args.seed}", "espsdr:bits": 8},
            "captures": captures, "annotations": []}
    out = Path(args.out); out.parent.mkdir(parents=True, exist_ok=True); base = out.name
    with tarfile.open(str(out) + ".sigmf", "w") as tar:
        for name, blob in ((base + ".sigmf-meta", json.dumps(meta, indent=1).encode()), (base + ".sigmf-data", np.concatenate(data).tobytes())):
            info = tarfile.TarInfo(name); info.size = len(blob); info.mtime = 1767225600; tar.addfile(info, io.BytesIO(blob))
    Path(str(out) + ".expected.json").write_text(json.dumps({"packets": expected}, indent=1))
    print(f"{out}.sigmf: {len(kinds)} bursts")


if __name__ == "__main__":
    main()
