#!/usr/bin/env python3
"""Fault-injecting JSON-RPC proxy for e2e/adversarial.sh.

usage: rpcproxy.py <listen port> <upstream url> <control json file> [seed]

The control file is re-read on every request (missing/empty = transparent). Keys:
  fail      fraction of requests answered with a JSON-RPC error / HTTP 502 (never forwarded)
  hang      fraction of requests that sleep `hang_s` seconds (default 35) before answering an error
  delay     seconds added to every request
  lose_send fraction of eth_sendRawTransaction that ARE forwarded but answered with an error
  flip_input   true: flip one byte of the batch callData in eth_getTransactionByHash replies
  drop_consumed true: drop ExecutionConsumed logs from eth_getLogs replies
  fail_receipt_of  tx hash: answer the first eth_getTransactionReceipt for it with a JSON-RPC error
  fail_methods  list of "method" or "method:<json of params[0]>" (e.g. "evm_setAutomine:true"): every
                matching request is answered with a JSON-RPC error (never forwarded)
Counters are appended to <control file>.stats on every injected fault.
"""
import json, random, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, UP, CTL = int(sys.argv[1]), sys.argv[2], sys.argv[3]
RNG = random.Random(int(sys.argv[4]) if len(sys.argv) > 4 else 1)
CONSUMED = "0x"
FAILED_ONCE = set()  # ExecutionConsumed topic, filled lazily from the first eth_getLogs topics filter


def ctl():
    try:
        with open(CTL) as f:
            return json.load(f)
    except Exception:
        return {}


def stat(what):
    with open(CTL + ".stats", "a") as f:
        f.write(what + "\n")


def upstream(body):
    req = urllib.request.Request(UP, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def tamper(c, req, resp):
    global CONSUMED
    m = req.get("method")
    if m == "eth_getLogs":
        topics = (req.get("params") or [{}])[0].get("topics") or []
        if topics and isinstance(topics[0], list) and len(topics[0]) == 2:
            CONSUMED = topics[0][1]
        if c.get("drop_consumed") and isinstance(resp.get("result"), list):
            before = len(resp["result"])
            resp["result"] = [l for l in resp["result"] if l["topics"][0] != CONSUMED]
            if len(resp["result"]) != before:
                stat("drop_consumed")
    if m == "eth_getTransactionByHash" and c.get("flip_input") and resp.get("result"):
        inp = resp["result"]["input"]
        if len(inp) > 2000:
            i = len(inp) // 2  # inside the entries / batch callData (the proofs are at the end)
            resp["result"]["input"] = inp[:i] + ("0" if inp[i] != "0" else "1") + inp[i + 1:]
            stat("flip_input")
    return resp


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, body):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        c = ctl()
        if c.get("delay"):
            time.sleep(float(c["delay"]))
        try:
            req = json.loads(body)
        except Exception:
            req = {}
        single = req if isinstance(req, dict) else {}
        r = RNG.random()
        if r < float(c.get("hang", 0)):
            stat("hang")
            time.sleep(float(c.get("hang_s", 35)))
            return self.reply(502, b"bad gateway")
        if r < float(c.get("hang", 0)) + float(c.get("fail", 0)):
            stat("fail")
            if RNG.random() < 0.5:
                return self.reply(502, b"<html>bad gateway</html>")
            err = {"jsonrpc": "2.0", "id": single.get("id"), "error": {"code": -32000, "message": "injected"}}
            return self.reply(200, json.dumps(err).encode())
        m, p0 = single.get("method"), json.dumps((single.get("params") or [None])[0])
        if any(f in (m, f"{m}:{p0}") for f in c.get("fail_methods") or []):
            stat("fail_method " + str(m))
            err = {"jsonrpc": "2.0", "id": single.get("id"), "error": {"code": -32000, "message": "injected"}}
            return self.reply(200, json.dumps(err).encode())
        h = str(c.get("fail_receipt_of") or "").lower()
        if h and h not in FAILED_ONCE and single.get("method") == "eth_getTransactionReceipt" \
                and str((single.get("params") or [""])[0]).lower() == h:
            FAILED_ONCE.add(h)
            stat("fail_receipt")
            err = {"jsonrpc": "2.0", "id": single.get("id"), "error": {"code": -32000, "message": "injected"}}
            return self.reply(200, json.dumps(err).encode())
        try:
            out = upstream(body)
        except Exception as e:
            return self.reply(502, str(e).encode())
        if single.get("method") == "eth_sendRawTransaction" and RNG.random() < float(c.get("lose_send", 0)):
            stat("lose_send")
            err = {"jsonrpc": "2.0", "id": single.get("id"), "error": {"code": -32000, "message": "injected: response lost"}}
            return self.reply(200, json.dumps(err).encode())
        if c.get("flip_input") or c.get("drop_consumed") or single.get("method") == "eth_getLogs":
            try:
                resp = json.loads(out)
                if isinstance(resp, dict):
                    out = json.dumps(tamper(c, single, resp)).encode()
            except Exception:
                pass
        self.reply(200, out)


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
