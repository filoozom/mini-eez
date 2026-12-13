#!/usr/bin/env python3
"""Seeded mixed-traffic soak for e2e/adversarial.sh (section 16).

Actors: several L2 accounts (ML-DSA seeds) and L1 users (Anvil keys) send random traffic through the
node in both directions; a mover makes direct L1 AMM swaps (price moves). Each actor has at most one
tx outstanding. At the end every submitted tx must reach a terminal receipt. Writes a JSON summary.
"""
import argparse, json, random, subprocess, time, urllib.request

ap = argparse.ArgumentParser()
for a in ("node", "l1", "bin", "dep", "l2", "l1keys", "mover", "out"):
    ap.add_argument("--" + a, required=True)
ap.add_argument("--secs", type=int, default=300)
ap.add_argument("--seed", type=int, default=42)
o = ap.parse_args()
rng = random.Random(o.seed)
dep = json.load(open(o.dep))
TA, TB, VAULT, AMM = dep["tokenA"], dep["tokenB"], dep["vault"], dep["amm"]
TERMINAL = {"included", "dropped", "rejected", "forwarded", "reorged"}
# An earlier balance plus one can become affordable before this tx is executed.
# Keep negative cases above the entire fixture supply, even during concurrent deposits.
OVERDRAW = 1 << 128


def sh(*args, timeout=60):
    r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    return r.stdout.strip() if r.returncode == 0 else None


def rpc(url, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=30)).get("result")


def receipts(hashes):
    body = json.dumps([{"jsonrpc": "2.0", "id": i, "method": "mini_getTransactionReceipt", "params": [h]}
                       for i, h in enumerate(hashes)]).encode()
    req = urllib.request.Request(o.node, data=body, headers={"Content-Type": "application/json"})
    out = json.load(urllib.request.urlopen(req, timeout=30))
    return {hashes[r["id"]]: (r.get("result") or {}) for r in out}


def bal(token, who):
    return int(rpc(o.node, "mini_getBalance", [token, who]), 16)


l2 = [{"seed": s, "addr": json.loads(sh(o.bin, "keygen", "--seed", s))["address"]}
      for s in o.l2.split(",")]
l1 = [{"key": k, "addr": sh("cast", "wallet", "address", k)} for k in o.l1keys.split(",")]
fresh = ["0x" + "%040x" % rng.getrandbits(160) for _ in range(5)]
addresses = {a["addr"] for a in l2} | {a["addr"] for a in l1} | set(fresh)
outstanding = {}  # actor -> (hash, kind, t0)
done = []  # (kind, receipt, latency)
submitted = {}
end = time.time() + o.secs
log = lambda *a: print(time.strftime("%H:%M:%S"), *a, flush=True, file=__import__("sys").stderr)


def l2_action(a):
    tok = rng.choice([TA, TB])
    b = bal(tok, a["addr"])
    kind = rng.choices(["transfer", "bridge_out", "round_trip", "overdraw"], [5, 2, 2, 1])[0]
    base = [o.bin, "--rpc", o.node, "send", "--seed", a["seed"], "--no-wait"]
    if kind == "overdraw" or b < 10:
        return "overdraw", base + ["transfer", tok, a["addr"], str(OVERDRAW + len(submitted))]
    amt = rng.randint(1, max(1, b // 10))
    if kind == "transfer":
        to = rng.choice([x["addr"] for x in l2] + [x["addr"] for x in l1] + fresh)
        return kind, base + ["transfer", tok, to, str(amt)]
    if kind == "bridge_out":
        dest = rng.choice([[], [l1[0]["addr"]]])
        return kind, base + ["bridge-out", tok, str(amt)] + dest
    a_bal = bal(TA, a["addr"])
    if a_bal < 10**15:
        return "transfer", base + ["transfer", tok, a["addr"], "1"]
    return kind, base + ["round-trip", str(rng.randint(10**15, min(a_bal, 5 * 10**18))), "300"]


def l1_action(a):
    tok = rng.choice([TA, TB])
    kind = rng.choices(["deposit", "withdraw", "overwithdraw"], [5, 3, 1])[0]
    if kind == "deposit":
        to = rng.choice([x["addr"] for x in l2] + [a["addr"]])
        args = [VAULT, "deposit(address,uint256,address)", tok, str(rng.randint(1, 10**19)), to]
    else:
        b = bal(tok, a["addr"])
        if kind == "withdraw" and b == 0:
            kind, args = "deposit", [VAULT, "deposit(address,uint256,address)", tok, str(10**18), a["addr"]]
        else:
            amt = rng.randint(1, b) if kind == "withdraw" else OVERDRAW + len(submitted)
            args = [VAULT, "withdraw(address,uint256,address)", tok, str(amt), a["addr"]]
    return kind, ["cast", "send", *args, "--private-key", a["key"], "--rpc-url", o.node, "--gas-limit", "1000000", "--async"]


moves = 0
submit_errors = 0
actors = [("l2", a) for a in l2] + [("l1", a) for a in l1]
while time.time() < end or outstanding:
    if time.time() > end + 240:
        break
    if outstanding:
        try:
            rs = receipts([v[0] for v in outstanding.values()])
        except Exception as e:
            log("receipt poll failed", e)
            rs = {}
        for actor, (h, kind, t0) in list(outstanding.items()):
            r = rs.get(h, {})
            if r.get("status") in TERMINAL:
                done.append((kind, r, time.time() - t0))
                del outstanding[actor]
    if time.time() < end:
        if rng.random() < 0.05:
            tin = rng.choice([TA, TB])
            sh("cast", "send", AMM, "swapExactIn(address,uint256,uint256,address)", tin, str(rng.randint(1, 200) * 10**18), "0",
               sh("cast", "wallet", "address", o.mover), "--private-key", o.mover, "--rpc-url", o.l1)
            moves += 1
        idle = [x for x in actors if id(x[1]) not in outstanding]
        if idle:
            side, a = rng.choice(idle)
            kind, cmd = l2_action(a) if side == "l2" else l1_action(a)
            h = sh(*cmd)
            if h and h.startswith("0x") and len(h) == 66:
                outstanding[id(a)] = (h, side + ":" + kind, time.time())
                submitted[h] = side + ":" + kind
            else:
                submit_errors += 1
                log("submit failed", side, kind)
    time.sleep(0.3)

by_status, by_kind, retried, fa, lat = {}, {}, 0, 0, []
for kind, r, l in done:
    s = r["status"]
    by_status[s] = by_status.get(s, 0) + 1
    by_kind.setdefault(kind, {}).setdefault(s, 0)
    by_kind[kind][s] += 1
    n = len(r.get("failedAttempts") or [])
    fa += n
    retried += n > 0
    if s == "included":
        lat.append(l)
summary = {
    "secs": o.secs, "seed": o.seed, "submitted": len(done) + len(outstanding), "unique_hashes": len(submitted), "by_status": by_status, "by_kind": by_kind,
    "submit_errors": submit_errors,
    "unexpected_overdrafts": sum(r["status"] not in {"dropped", "rejected"} for k, r, _ in done
                                 if k in {"l1:overwithdraw", "l2:overdraw"}),
    "retried": retried, "failed_attempts": fa, "nonterminal": len(outstanding), "price_moves": moves,
    "tps_included": round(by_status.get("included", 0) / o.secs, 3),
    "mean_latency_s": round(sum(lat) / len(lat), 1) if lat else None,
    "addresses": sorted(addresses),
}
json.dump(summary, open(o.out, "w"), indent=1)
log(json.dumps({k: v for k, v in summary.items() if k != "addresses"}))
