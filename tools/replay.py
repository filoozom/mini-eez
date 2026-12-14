#!/usr/bin/env python3
"""Turn mini-node history/explain JSON into a terminal summary or standalone HTML."""
import argparse
import json
import sys
from html import escape
from pathlib import Path


def short(value):
    return value[:10] + "…" + value[-6:] if value else "unknown"


def amount(value):
    """Format the 18-decimal demo tokens with integer arithmetic."""
    q, r = divmod(int(value), 10**18)
    return f"{q}.{r:018d}".rstrip("0").rstrip(".")


def method(step):
    name = step.get("call", {}).get("method")
    return name.split("(")[0] if name else step["op"]


def status(entry):
    if entry["effective"] is None:
        return "Proposal only"
    if entry["kind"] == "immediate":
        return "Executed" if entry["effective"] else "Skipped"
    return "Consumed" if entry["effective"] else "Unconsumed"


def evidence(entry):
    if entry["kind"] == "immediate":
        return f"ML-DSA-44 signer {short(entry['sender'])} · nonce {entry['nonce']}"
    if entry["effective"] is None:
        return "The witness cannot identify an L1 consumer."
    if not entry["effective"]:
        return "No matching ExecutionConsumed event survived in this block."
    suffix = " · root unchanged" if entry["before"] == entry["after"] else ""
    return f"L1 transaction {short(entry['consumer'])} consumed this answer{suffix}."


def repeats(batches):
    """Link successive occurrences of the same public inputs, including nonadjacent ones."""
    seen, pairs = {}, {}
    for i, batch in enumerate(batches, 1):
        digest = batch["publicInputsHash"]
        if digest in seen:
            j = seen[digest]
            pairs.setdefault(j, i)
            pairs[i] = j
        seen[digest] = i
    return pairs


def compare(batches, i, j):
    def summary(k):
        rows = batches[k - 1]["entries"]
        if len(rows) == 1:
            return f"the entry was {status(rows[0]).lower()}"
        return f"{sum(e['effective'] is True for e in rows)} of {len(rows)} entries took effect"

    return f"Here {summary(i)}. In batch {j:02}, {summary(j)}. L1 events determine settlement."


def find_transaction(report, tx):
    """Match actual post, signed L2 and L1 consumer hashes. Offline runs also know failed attempts."""
    key = tx.lower().removeprefix("0x")
    if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("expected a full 32-byte transaction hash")
    matches = set()
    for i, batch in enumerate(report["batches"], 1):
        post = batch.get("post")
        hashes = [post]
        hashes.extend(attempt.get("l1Tx") for attempt in batch.get("failedAttempts", []))
        for entry in batch["entries"]:
            hashes.extend((entry.get("tx"), entry.get("consumer")))
        if post and report.get("retry", {}).get("includedPost") == post:
            hashes.append(report["retry"]["failedPost"])
        if post and report.get("partial", {}).get("post") == post:
            hashes.append(report["partial"]["reverted"])
        if any(h and h.lower() == "0x" + key for h in hashes):
            matches.add(i)
    if not matches:
        raise ValueError("transaction absent from this report. A history scan only sees successful posts and their logs.")
    return matches


def title(batch):
    entries = batch["entries"]
    if not entries:
        return "Empty batch"
    if {e["effective"] for e in entries} == {True, False}:
        return "Partial settlement"
    if len({e["kind"] for e in entries}) > 1:
        return "Mixed batch"
    names = [method(s) for e in entries for s in e["steps"]]
    if len(entries) == 1 and entries[0]["kind"] == "immediate" and names == ["Transfer"]:
        return "L2 transfer"
    if entries[0]["kind"] == "deferred" and all(len(e["steps"]) == 1 for e in entries):
        if names == ["balanceOf"] * 3 + ["transfer"] * 2 + ["balanceOf"] * 3:
            return "L1 multicall"
        if names == ["transfer"]:
            return "L2 ledger payment"
    if names == ["releaseToProxy", "approve", "swapExactIn", "approve", "pull"]:
        return "L2 round trip"
    if names == ["releaseToProxy", "approve", "swap", "approve", "pull"]:
        return "Round-trip fixture"
    if names == ["balanceOf", "burn", "mint", "balanceOf"]:
        return "L1 round trip"
    if names == ["mint"] and entries[0]["success"]:
        return "Deposit" if entries[0]["effective"] else "Proposed mint"
    if len(entries) == 1:
        return entries[0]["kind"].capitalize() + " entry"
    return f'{len(entries)} {entries[0]["kind"]} entries'


def describe(step, tokens):
    c = step.get("call", {})
    name = method(step)
    args = c.get("args", [])
    def units(n, token):
        if token in tokens:
            return f"{amount(n)} {tokens[token]}"
        return f"{n} base units of {short(token)}"

    if len(args) == 3 and name in ("mint", "burn", "releaseToProxy", "release", "pull", "transfer"):
        n = units(args[2], args[0])
        origin = step.get("amount", "")
        result = f" The amount comes from {origin}." if origin.startswith("op ") else ""
        return {
            "mint": f"Credit {n} on L2 against the vault deposit.",
            "burn": f"Debit {n} on L2 for withdrawal from the vault.",
            "transfer": f"Send {n} from {short(c['source'])} to {short(args[1])} on L2.",
            "release": f"Release {n} from the vault to {short(args[1])}.",
            "releaseToProxy": f"Burn {n} on L2 and release it to the sender’s proxy on L1.",
            "pull": f"Pull {n} into the vault and credit L2.{result}",
        }[name]
    if name == "balanceOf" and len(args) == 2 and c["result"].isdigit():
        return f"Read {short(args[1])} on L2. Return {units(c['result'], args[0])} to the L1 caller."
    if name == "approve" and len(args) == 2:
        return f"Authorize {short(args[0])} to spend {units(args[1], c['target'])}."
    if name == "swap" and len(args) == 3:
        return f"Swap {units(args[2], args[0])}. Supplied result {c['result']} for {short(args[1])}."
    if name == "swapExactIn" and len(args) == 4 and c["result"].isdigit():
        out = amount(c["result"]) + " output tokens" if args[0] in tokens else c["result"] + " base units"
        return f"Swap {units(args[1], args[0])} in the L1 pool. The pool returns {out}."
    if step["op"] == "Transfer":
        n = step["amount"]
        if step["token"] in tokens and n.isdigit():
            n = amount(n) + " " + tokens[step["token"]]
        return f"Move {n} to {short(step['to'])} on L2. No L1 call."
    if c:
        return f"{short(c['source'])} → {short(c['target'])} · result {c['result']}"
    return step["op"]


def fields(obj):
    def row(k, v):
        value = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
        return f"<dt>{escape(k)}</dt><dd>{escape(value)}</dd>"
    return "<dl>" + "".join(row(k, v) for k, v in obj.items()) + "</dl>"


def action(entry, step, tokens):
    if not entry["success"]:
        return "Simulation reverted. " + step.get("call", {}).get("result", "")
    prefix = {None: "Proposed only · ", False: "No effect · ", True: ""}
    return prefix[entry["effective"]] + describe(step, tokens)


def entry_html(entry, tokens):
    live = entry["effective"]
    kind = entry["kind"]
    cls = "unknown" if live is None else ("yes" if live else "no")
    lane = "L2 → L1" if kind == "immediate" else "L1 → L2"
    tag = "L2 tx" if kind == "immediate" else f"Queue {int(entry['queueIndex'])}"
    items = []
    for i, step in enumerate(entry["steps"]):
        route = lane if "call" in step else "L2 only"
        note = action(entry, step, tokens)
        details = {k: v for k, v in step.items() if k != "call"}
        details.update(step.get("call", {}))
        items.append(f'''<details class="step"><summary>
          <span class="num">{i:02}</span><span class="route">{route}</span>
          <span><b>{escape(method(step))}</b><small>{escape(note)}</small></span></summary>
          {fields(details)}</details>''')
    meta = {k: v for k, v in entry.items() if k != "steps"}
    failure = " · simulated revert" if not entry["success"] else ""
    return f'''<div class="entry {cls}"><div class="entryhead">
        <strong>{tag} · {escape(kind)}{failure}</strong>
        <span class="status">{status(entry)}</span></div>
        <p class="evidence">{escape(evidence(entry))}</p>
        {''.join(items)}
        <details class="meta"><summary>Entry {int(entry['index'])} · proposed roots and identifiers</summary>{fields(meta)}</details>
        </div>'''


def supply_rows(b, tokens):
    for row in b.get("supply", []):
        name = tokens.get(row["token"], short(row["token"]))
        before, after = amount(row["before"]), amount(row["settled"])
        yield f"{name} supply · {before} → {after}" if before != after else f"{name} supply · unchanged at {before}"


def batch_html(i, report, tokens, pair):
    b = report["batches"][i - 1]
    retry, partial = report.get("retry"), report.get("partial")
    entries = b["entries"]
    proposed = b["proposedRoot"]
    settled = b.get("settledRoot")
    block = f"Block {b['block']}" if "block" in b else "Witness"
    keys = "key" if b["keysTouched"] == 1 else "keys"
    stats = [f"{b['witnessBytes']:,} B witness", f"{b['keysTouched']} {keys}", f"{b['callDataBytes']:,} B inputs"]
    if "gasUsed" in b:
        stats.append(f"{b['gasUsed']:,} post gas")
    note = ""
    if retry and retry["includedPost"] == b.get("post"):
        note = f'''<aside>The pool price moved. The first post reverted in block {int(retry["block"])}.
        Its root stayed at {escape(short(retry["root"]))}. The sequencer simulated again and retried the same L2 transaction.
        <details><summary>Retry evidence</summary>{fields(retry)}</details></aside>'''
    for failed in b.get("failedAttempts", []):
        note += f'''<aside>An earlier attempt failed in block {int(failed["l1Block"])}.
        The receipt above belongs to the retry.
        <details><summary>Earlier attempt</summary>{fields(failed)}</details></aside>'''
    if partial and partial["post"] == b.get("post"):
        note += """<aside>The first user’s deposit settled. The price moved before the next
        user’s L1 swap, which then reverted. That transaction rolled back all four of its
        module calls, including the initial balance read.</aside>"""
    elif pair and settled:
        note += f'''<aside class="comparison">The public inputs hash matches
        <a href="#batch-{pair}">batch {pair:02}</a>. {compare(report["batches"], i, pair)}</aside>'''
    elif any(e["effective"] is False for e in entries):
        note += "<aside>At least one proposed entry had no effect. Only executed or consumed entries count toward the settled root.</aside>"
    if settled is None:
        note += "<aside>This witness describes a proposal. It contains no L1 receipt or consumption logs.</aside>"
    roots = [("Before", b["preRoot"]), ("Proposed", proposed), ("Settled", settled)]
    strip = "".join(f"<div><small>{label}</small><code>{escape(short(root))}</code></div>" for label, root in roots)
    supply = "".join(f"<p>{escape(row)}</p>" for row in supply_rows(b, tokens))
    meta = {k: v for k, v in b.items() if k != "entries"}
    return f'''<article id="batch-{i}">
      <header><span>{escape(block)} &nbsp; / &nbsp; Batch {i:02}</span><a href="#top">↑ Index</a></header>
      <h2>{escape(title(b))}</h2><p class="stats">{' &nbsp; · &nbsp; '.join(stats)}</p>
      {note}<div class="roots">{strip}</div><div class="supply">{supply}</div>
      {''.join(entry_html(e, tokens) for e in entries)}
      <details class="meta"><summary>Batch evidence and public inputs</summary>{fields(meta)}</details>
    </article>'''


def html(report, matches=None):
    batches = report["batches"]
    tokens = {x["token"]: x["symbol"] for x in report.get("inventory", [])}
    index = "".join(f'<a href="#batch-{i}"><span>{i:02}</span>{escape(title(b))}</a>' for i, b in enumerate(batches, 1))
    pairs = repeats(batches)
    cards = "".join(batch_html(i, report, tokens, pairs.get(i)) for i in range(1, len(batches) + 1))
    focus = ""
    if matches:
        links = ", ".join(f'<a href="#batch-{i}">batch {i:02}</a>' for i in sorted(matches))
        focus = f'<aside class="comparison">Transaction found in {links}. The full report follows.</aside>'
    entries = [e for b in batches for e in b["entries"]]
    settled = sum(e["effective"] is True for e in entries)
    sub = f"{settled} of {len(entries)} entries took effect" if report["source"] != "witness only" else "Settlement unknown"
    inventory = ""
    for item in report.get("inventory", []):
        match = "=" if item["vault"] == item["supply"] else "≠"
        inventory += f'''<p><b>Token {escape(item["symbol"])}</b> &nbsp;
        Vault {amount(item["vault"])} {match} supply {amount(item["supply"])}</p>'''
    if inventory:
        inventory = "<h3>Final inventory</h3>" + inventory
    evidence = fields({k: v for k, v in report.items() if k != "batches"})
    css = Path(__file__).with_name("replay.css").read_text()
    verified = ("The follower replayed L1 logs and compared the resulting roots with EEZ. "
                "The ECDSA signer attests to execution. This is a trusted demo without a ZK proof."
                if report["source"] != "witness only" else
                "The node executed a partial trie witness locally. The results are supplied inputs. L1 settlement and attestation remain unknown.")
    count = "1 batch" if len(batches) == 1 else f"{len(batches)} batches"
    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>MinEEZ · Batch replay</title><style>{css}</style></head>
<body id="top"><main><div class="mast"><b>Min<i>EEZ</i></b><span>{escape(report["source"])}</span></div>
<section class="hero"><h1>Batch replay</h1><p>{count} &nbsp; / &nbsp; {sub}</p>
<div class="lanes"><div><strong>Immediate &nbsp; L2 → L1</strong>
<p>One signed transaction can make several calls. EEZ runs them during the post and checks the results.</p></div>
<div><strong>Deferred &nbsp; L1 → L2</strong>
<p>The post queues answers. A later L1 call in the same block must consume each answer for it to count.</p></div></div>
<p class="intro">{verified}</p></section>
<div class="layout"><nav aria-label="Batch index"><h3>Batch index</h3>{index}<a href="#end">Final checks ↓</a></nav>
<section>{focus}<p class="tip">Expand a step for arguments, raw bytes and results. Operations and queue positions start at zero.</p>
{cards}<article id="end"><header>Replay summary<a href="#top">↑ Index</a></header>{inventory}
<details open><summary>Run details</summary>{evidence}</details>
<p>Method names come from matching ABI selectors. Inspect raw bytes for unknown contracts. A witness contains the trie paths touched by execution and hashes for untouched subtrees.</p>
</article></section></div></main></body></html>'''


def terminal(report, matches=None):
    print(report["source"])
    tokens = {x["token"]: x["symbol"] for x in report.get("inventory", [])}
    pairs = repeats(report["batches"])
    for n, b in enumerate(report["batches"], 1):
        if matches and n not in matches:
            continue
        if report.get("retry", {}).get("includedPost") == b.get("post") and b.get("post"):
            print(f"\nPrior post reverted in block {report['retry']['block']}. Same L2 transaction, fresh results.")
        for failed in b.get("failedAttempts", []):
            print(f"\nEarlier attempt {short(failed['l1Tx'])} failed in block {int(failed['l1Block'])}. The retry follows.")
        print(f"\nBatch {n:02}  ·  Block {b.get('block', '—')}  ·  {title(b)}  ·  {b['witnessBytes']} witness bytes")
        if n in pairs and b.get("settledRoot"):
            print("  Same public inputs hash. " + compare(report["batches"], n, pairs[n]))
        if b.get("post") and report.get("partial", {}).get("post") == b["post"]:
            print(f"  L1 transaction {report['partial']['reverted']} reverted after a price move.")
        print(f"  pre {short(b['preRoot'])} → proposed {short(b['proposedRoot'])} → settled {short(b.get('settledRoot'))}")
        for row in supply_rows(b, tokens):
            print("  " + row)
        for e in b["entries"]:
            print(f"  [{e['index']}] {e['kind']} · {status(e)} · {evidence(e)}")
            for i, step in enumerate(e["steps"]):
                print(f"    {i} {method(step)} · {action(e, step, tokens)}")
        print(f"  Public inputs hash {b['publicInputsHash']}")

    for row in report.get("inventory", []):
        print(f"Final inventory · token {row['symbol']} · vault {amount(row['vault'])} · L2 supply {amount(row['supply'])}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=argparse.FileType("r"), default=sys.stdin)
    parser.add_argument("--html", type=Path, help="write standalone HTML instead of a terminal summary")
    parser.add_argument("--tx", help="find a full L1 post, L1 consumer or signed L2 transaction hash")
    args = parser.parse_args()
    data = json.load(args.input)
    try:
        selected = find_transaction(data, args.tx) if args.tx is not None else None
    except ValueError as exc:
        parser.error(str(exc))
    if args.html:
        args.html.write_text(html(data, selected), encoding="utf-8")
    else:
        terminal(data, selected)
