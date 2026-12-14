"""Structural and data checks for the self-contained replay viewer."""
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import unittest

import replay


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids, self.anchors = [], []
        self.tags = []
        self.summaries = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "iframe", "img", "link"):
            raise AssertionError(tag)
        attr = dict(attrs)
        if "id" in attr:
            self.ids.append(attr["id"])
        if tag == "a":
            assert attr["href"].startswith("#")
            self.anchors.append(attr["href"][1:])
        if tag == "summary":
            assert self.tags[-1] == "details"
            self.summaries += 1
        if tag != "meta":
            self.tags.append(tag)

    def handle_endtag(self, tag):
        assert self.tags.pop() == tag, tag


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(__file__).resolve().parents[1] / "docs/demo.json"

    def test_direct_transfer(self):
        step = {"op": "Transfer", "token": "token-b", "amount": "1", "to": "0x" + "ab"*20}
        entry = {"kind": "immediate", "effective": True, "steps": [step]}
        self.assertEqual(replay.title({"entries": [entry]}), "L2 transfer")
        self.assertIn("0.000000000000000001 B", replay.describe(step, {"token-b": "B"}))

    def test_integer_amounts(self):
        self.assertEqual(replay.amount("1"), "0.000000000000000001")
        self.assertEqual(replay.amount("99600698103990321649"), "99.600698103990321649")
        self.assertEqual(replay.amount("0"), "0")

    def test_synchronous_ledger_calls(self):
        def deferred(name):
            return {"kind": "deferred", "effective": True, "steps": [{"op": "LEDGER", "call": {"method": name}}]}

        read, send = deferred("balanceOf(address,address)"), deferred("transfer(address,address,uint256)")
        calls = [read]*3 + [send]*2 + [read]*3
        self.assertEqual(replay.title({"entries": calls}), "L1 multicall")
        self.assertEqual(replay.title({"entries": [send]}), "L2 ledger payment")
        self.assertNotEqual(replay.title({"entries": calls[3:] + calls[:3]}), "L1 multicall")
        self.assertEqual(replay.title({"entries": calls[:-1] + [dict(read, effective=False)]}), "Partial settlement")

    def test_no_settlement_claim_for_witness(self):
        report = {"source": "witness only", "batches": []}
        page = replay.html(report)
        self.assertIn("Settlement unknown", page)
        self.assertNotIn("replayed L1 logs", page)

    def test_browser_retry_lookup(self):
        report = json.loads(self.path.read_text())
        attempt = report.pop("retry")
        report["batches"][9]["failedAttempts"] = [
            {"l1Tx": attempt["failedPost"], "l1Block": attempt["block"], "reason": "<failed>"}
        ]
        self.assertEqual(replay.find_transaction(report, attempt["failedPost"]), {10})
        page = replay.html(report)
        self.assertIn("An earlier attempt failed", page)
        self.assertNotIn("<failed>", page)

    def test_hash_lookup(self):
        report = json.loads(self.path.read_text())
        batches = report["batches"]
        for tx, i in [
            (batches[0]["post"], 1), (batches[1]["entries"][0]["tx"], 2),
            (batches[3]["entries"][1]["consumer"], 4),
            (report["retry"]["failedPost"], 10), (report["partial"]["reverted"], 11),
        ]:
            selected = replay.find_transaction(report, tx.upper())
            self.assertEqual(selected, {i})
            self.assertIn(f'Transaction found in <a href="#batch-{i}">', replay.html(report, selected))
        for tx in ["", "0x1234", "0x" + "00" * 32, batches[0]["publicInputsHash"]]:
            with self.assertRaises(ValueError):
                replay.find_transaction(report, tx)

    def test_repeated_digest_different_outcomes(self):
        report = json.loads(self.path.read_text())
        batches = report["batches"]
        self.assertEqual(replay.repeats(batches), {8: 9, 9: 8})
        self.assertNotEqual(batches[7]["settledRoot"], batches[8]["settledRoot"])
        self.assertEqual(replay.repeats([batches[7], batches[0], batches[8]]), {1: 3, 3: 1})
        self.assertIn("Here the entry was unconsumed. In batch 09, the entry was consumed.", replay.html(report))

    def test_demo(self):
        self.check_demo(self.path, self.path.with_suffix(".html"))
        if folder := os.environ.get("MINI_FRESH_REPLAY"):
            self.check_demo(Path(folder) / "history.json", Path(folder) / "replay.html")

    def check_demo(self, path, output):
        report = json.loads(path.read_text())
        self.assertEqual(len(report["batches"]), 11)
        entries = [e for b in report["batches"] for e in b["entries"]]
        self.assertEqual(sum(e["effective"] for e in entries), 16)
        supply = {row["token"]: "0" for row in report["inventory"]}
        root = report["initialRoot"]
        for batch in report["batches"]:
            self.assertEqual(batch["preRoot"], root)
            for entry in batch["entries"]:
                if entry["effective"]:
                    self.assertEqual(entry["before"], root)
                    root = entry["after"]
            self.assertEqual(root, batch["settledRoot"])
            for row in batch["supply"]:
                self.assertEqual(row["before"], supply[row["token"]])
                supply[row["token"]] = row["settled"]
        self.assertEqual(supply, {row["token"]: row["supply"] for row in report["inventory"]})
        for row in report["batches"][7]["supply"]:
            self.assertEqual(row["before"], row["settled"])
        self.assertEqual(root, report["root"])
        self.assertTrue(all(i["supply"] == i["vault"] for i in report["inventory"]))
        page = replay.html(report)
        self.assertIn("Partial settlement", page)
        self.assertIn("op 2 result word 0", page)
        self.assertIn("99.600698103990321649", page)
        self.assertIn("No effect", page)
        parser = Page()
        parser.feed(page)
        parser.close()
        self.assertFalse(parser.tags)
        self.assertEqual(len(parser.ids), len(set(parser.ids)))
        self.assertEqual(set(parser.anchors), set(parser.ids))
        self.assertGreater(parser.summaries, len(entries))
        self.assertEqual(page, output.read_text())


if __name__ == "__main__":
    unittest.main()
