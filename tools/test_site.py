"""Optional Chromium test for the website. Start web/dev.mjs (or e2e/web.sh with --anvil)."""
import argparse
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

from playwright.sync_api import expect, sync_playwright


def rpc(method, params=None):
    """The test wallet is Anvil's own disposable fifth account. No external RPC ever."""
    request = Request("http://127.0.0.1:18845", json.dumps({
        "method": method, "params": params or [], "jsonrpc": "2.0", "id": 1,
    }).encode(), {"Content-Type": "application/json"})
    with urlopen(request, timeout=15) as result:
        response = json.load(result)
    if "error" in response:
        raise RuntimeError(response["error"]["message"])
    return response["result"]


def wallet_test(page, base, capture):
    assert rpc("web3_clientVersion").lower().startswith("anvil")
    user = rpc("eth_accounts")[4]
    deployment = json.loads((Path(__file__).parent.parent / "contracts/deployments/web.json").read_text())
    sends = []
    delay_receipt = False

    def provider(req):
        method = req["method"]
        if method in ("eth_requestAccounts", "eth_accounts"):
            return [user]
        if method == "eth_getTransactionReceipt" and delay_receipt:
            return None
        assert method in ("eth_chainId", "eth_call", "eth_getCode", "eth_sendTransaction", "eth_getTransactionReceipt")
        if method == "eth_sendTransaction":
            tx = req["params"][0]
            target = {"0xec2c0c4e": "accounts", "0x68c2a86f": "gateway", "0xee0e0134": "payments"}[tx["data"][:10]]
            assert tx["to"].lower() == deployment[target].lower()
            assert tx["from"] == user and tx["value"] == "0x0"
            sends.append(tx["data"][:10])
            tx["gas"] = "0x7fffff"
        return rpc(method, req["params"])

    def install_wallet(tab):
        tab.expose_function("anvilOnly", provider)
        tab.add_init_script("""window.walletEvents = {}
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
            window.ethereum = {request:req=>window.anvilOnly(req),
              on:(name,fn)=>window.walletEvents[name]=fn}""")

    install_wallet(page)
    page.goto("about:blank")
    page.goto(base + "#builder")
    expect(page.locator("#network-name")).to_have_text("Local Anvil")
    ready(page)
    page.locator("#wallet").click()
    expect(page.locator("#identity-origin")).to_contain_text("New key")
    expect(page.locator("#identity")).to_be_visible()
    who = page.locator("#account-id").inner_text()
    proxy = page.locator("#proxy-id").inner_text()
    assert len({user.lower(), who.lower(), proxy.lower()}) == 3 and len(who) == len(proxy) == 42
    for target, address in [("address", who), ("proxy", proxy)]:
        page.locator("#copy-" + target).click()
        assert page.evaluate("window.copied") == address
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.locator("#check-key").click()
    expect(page.locator("#key-result")).to_contain_text("Key verified")
    assert not sends and not requests
    editor, review = page.locator("#function-code"), page.locator("#function-review")
    check = page.locator("#review-function")
    for body, reason in [("  l1.deposit(A, ONE);", "Mint enough"), (None, "Need one A in total")]:
        if body:
            editor.fill(body)
        else:
            page.locator("[data-example=check]").click()
        check.click()
        expect(page.locator("#code-message")).to_contain_text(reason, timeout=25000)
        expect(review).to_be_hidden()
        assert not sends

    def choose(name, count):
        page.locator(f"[data-example={name}]").click()
        check.click()
        expect(review).to_be_visible(timeout=25000)
        expect(page.locator("#review-count")).to_contain_text(f"{count} synchronous L2 call")
        expect(review).to_contain_text("one batch")
        assert "executeCrossChain" not in editor.input_value()

    def wallet_b():
        return int(rpc("eth_call", [{"to": deployment["tokenB"], "data": "0x70a08231" + user[2:].zfill(64)},
                                    "latest"]), 16)

    # The same example takes a different branch when the wallet proxy is funded.
    scenarios = [("send", 4, 1, 0), ("check", 2, 1, 0), ("proxy", 3, 1, 1),
                 ("check", 1, 1, 1), ("split", 5, 2, 2), ("withdraw", 5, 2, 2),
                 ("spend", 2, 2.5, 1.5), ("redeem", 2, 2.5, 1), ("send", 4, 3.5, 1)]
    start_b = wallet_b()
    for i, (name, count, a, p) in enumerate(scenarios):
        choose(name, count)
        assert len(sends) == i
        if name in ("send", "split"):
            expect(review).to_contain_text("Send 1 A to your browser account")
            expect(review).to_contain_text(who)
            expect(review).to_contain_text("ML-DSA")
        if name in ("proxy", "split"):
            expect(review).to_contain_text("Available to your next function")
            expect(review).to_contain_text(proxy)
            expect(review).to_contain_text("Spending the proxy balance")
        if name in ("send", "withdraw"):
            expect(review).not_to_contain_text("Spending the proxy balance")
        if name == "split":
            expect(review).to_contain_text("Expected balance of your wallet on L2 is 3 A")
            snap(page, capture, "review", full=False)
            page.locator("#function-source > summary").click()
            expect(page.locator("#source-files")).to_contain_text(editor.input_value())
            page.locator("#function-review .cancel").click()
            expect(review).to_be_hidden()
            assert len(sends) == i
            choose(name, count)
            delay_receipt = True
        if name == "withdraw":
            expect(review).to_contain_text("Withdraw 1 B to your Chiado wallet")
            expect(review).to_contain_text(user)
        expect(page.locator("#review-balance")).to_contain_text(proxy)
        if name in ("spend", "redeem"):
            expect(review).to_contain_text("Spends 0.5 A you already hold")
            assert "mint" not in editor.input_value()
            snap(page, capture, "existing-" + name, full=False)
        submitted = editor.input_value()
        if name == "spend":
            # A temporary public RPC limit after inclusion only retries the
            # read. The wallet must see exactly one deployment request.
            page.route("**/api/state?*", lambda route: route.fulfill(
                status=503, json={"error": "Chiado is busy", "retryAfter": 2}), times=1)
        page.locator("#deploy-function").click()
        if name == "spend":
            expect(page.locator("#progress")).to_contain_text("Checking the same receipt", timeout=25000)
            assert len(sends) == i + 1
        if delay_receipt:
            expect(page.locator("#progress")).to_contain_text("Waiting for the wallet", timeout=25000)
            pending = page.evaluate("Object.entries(sessionStorage).filter(([k])=>k.startsWith('eez-mini:pending:'))")
            assert len(pending) == 1
            recovered = json.loads(pending[0][1])
            assert recovered["kind"] == "persistent" and recovered["source"] == wrap(submitted)
            assert len(sends) == i + 1
            page.reload()
            delay_receipt = False
            page.locator("#wallet").click()
            expect(page.locator("#check-pending")).to_be_enabled()
            expect(check).to_be_disabled()
            expect(page.locator("#account-id")).to_have_text(who)
            expect(page.locator("#identity-origin")).to_contain_text("Saved in this browser")
            page.locator("#check-pending").click()
            expect(page.locator("#function-receipt")).to_contain_text("Balance reads returned 1 A → 3 A → 2 A", timeout=25000)
            expect(editor).to_have_value(submitted, timeout=25000)
        receipt = page.locator("#function-receipt")
        expect(receipt).to_be_visible(timeout=25000)
        expect(receipt).to_contain_text("Function executed")
        expect(receipt).to_contain_text(f"{count} L2 call")
        if name == "check":
            expect(receipt).to_contain_text("root stayed the same")
            expect(receipt).to_contain_text("skipped the second read" if count == 1 else "covered the difference")
        if name == "withdraw":
            expect(receipt).to_contain_text("received 1 B on L1")
        expect(page.locator("#browser-balance")).to_have_text(f"{a} A · 0 B")
        expect(page.locator("#proxy-balance")).to_have_text(f"{p} A · 0 B")
        assert not page.evaluate("Object.keys(sessionStorage).some(k=>k.startsWith('eez-mini:pending:'))")
        assert sends == ["0xec2c0c4e"] * (i + 1)
        if name == "split":
            snap(page, capture, "split-result")
        receipt.locator("a").first.click()
        matched(page)
        expect(page.locator(".event[data-entry]")).to_have_count(count)
        if name == "split":
            expect(page.locator(".balance-list")).to_contain_text("Your ML-DSA account")
            expect(page.locator(".balance-list")).to_contain_text("Your wallet proxy")
            expect(page.locator(".balance-list")).to_contain_text("1 A → 2 A")
        if name == "withdraw":
            expect(page.locator(".order")).to_contain_text("Released 1 B")
        page.locator("#open-app").click()
        expect(check).to_be_enabled()
        print(f"PASS  Wallet ran {name}, {count} matched entries and one transaction", flush=True)
    assert wallet_b() - start_b == 10**18
    # A later deposit can hide an earlier spend if the review only compares
    # the closing balance to the opening balance. Show both before approval.
    editor.fill("  l2.transfer(A, browser, ONE);\n  l1.mint(A, ONE);\n  l1.deposit(A, ONE);")
    check.click()
    expect(review).to_be_visible(timeout=25000)
    expect(review).to_contain_text("Spends 1 A you already hold before a later deposit")
    expect(review).to_contain_text("No net change")
    page.locator("#function-review .cancel").click()
    assert len(sends) == len(scenarios)
    for target, address in [("browser", who), ("proxy", proxy)]:
        page.locator("#" + target + "-history").click()
        expect(page.locator("#search")).to_have_value(address)
        assert page.locator(".explore-row").count() >= 3
        page.locator("#open-app").click()

    # Another real browser context with the same EOA has a different ML-DSA
    # address and can read the original proxy balance, even in keyless mode.
    other = page.context.browser.new_page()
    install_wallet(other)
    def keyless(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "readOnly": True})
    other.route("**/api/state*", keyless)
    other.goto(base + "#builder")
    other.locator("#wallet").click()
    expect(other.locator("#identity")).to_be_visible()
    assert other.locator("#account-id").inner_text() != who
    expect(other.locator("#proxy-id")).to_have_text(proxy)
    expect(other.locator("#browser-balance")).to_have_text("0 A · 0 B")
    expect(other.locator("#proxy-balance")).to_have_text("1 A · 0 B")
    expect(other.locator("#review-function")).to_be_disabled()
    other.close()

    page.locator("#start-l2").click()
    native = page.locator("#native-dialog")
    page.locator("#native-amount").fill("0.1")
    operations = {"swap": 5, "release": 1, "return": 2, "withdraw": 1, "transfer": 1}
    for i, (action, count) in enumerate(operations.items()):
        page.locator(f"[data-native={action}]").click()
        page.locator("#native-review").click()
        expect(native).to_be_visible(timeout=25000)
        expect(native).to_contain_text(who)
        expect(native).to_contain_text(user)
        expect(page.locator("#native-review-steps li")).to_have_count(count)
        approved = json.loads(page.locator("#native-raw").text_content())
        assert int(approved["nonce"]) == i and len(approved["operations"]) == count
        assert len(approved["digest"]) == 66
        assert len(sends) == len(scenarios) + i
        if action == "swap":
            snap(page, capture, "native-review", full=False)
            native.locator(".close").click()
            expect(native).to_be_hidden()
            assert len(sends) == len(scenarios)
            page.locator("#native-review").click()
        page.locator("#native-submit").click()
        result = page.locator("#native-receipt")
        expect(result).to_be_visible(timeout=25000)
        expect(result).to_contain_text("settled", timeout=25000)
        assert sends[len(scenarios):] == ["0x68c2a86f"] * (i + 1)
        if action == "withdraw":
            expect(result).to_contain_text("sent 0.1 A to your Chiado wallet")
        if action == "swap":
            expect(result).to_contain_text("5 calls to Chiado")
            snap(page, capture, "native-result")
            result.locator("a").click()
            matched(page)
            expect(page.locator(".signed-calls li")).to_have_count(5)
            expect(page.locator(".signed-calls li").last).to_contain_text("amount returned by step 3")
            snap(page, capture, "native-explorer")
            page.go_back()
            expect(page.locator("#native-lab")).to_be_visible()
        print(f"PASS  Browser reviewed and settled L2 {action}, {count} operations", flush=True)
    expect(page.locator("#browser-balance")).to_contain_text("3.2 A")
    expect(page.locator("#proxy-balance")).to_contain_text("1.1 A")
    # Fund the older router address explicitly, then approve an optional move.
    # This never touches any account outside the disposable chain.
    old = "0x" + rpc("eth_call", [{"to": deployment["payments"], "data": "0x7ce38c39"+user[2:].zfill(64)}, "latest"])[-40:]
    expect(page.locator("#legacy-account")).to_be_hidden()
    page.locator("#native-recipient").select_option("account")
    page.locator("#native-to").fill(old)
    page.locator("#native-review").click()
    expect(native).to_be_visible(timeout=25000)
    page.locator("#native-submit").click()
    expect(page.locator("#legacy-account")).to_be_visible(timeout=25000)
    expect(page.locator("#legacy-balance")).to_have_text("0.1 A · 0 B")
    expect(page.locator("#move-b")).to_be_hidden()
    page.locator("#move-a").click()
    expect(page.locator("#move-dialog")).to_contain_text("1.1 A to 1.2 A")
    expect(page.locator("#move-dialog")).to_contain_text(proxy)
    snap(page, capture, "move-review", full=False)
    page.locator("#move-dialog .cancel").click()
    assert sends[-1] == "0x68c2a86f"
    page.locator("#move-a").click()
    page.locator("#move-confirm").click()
    expect(page.locator("#move-result")).to_contain_text("Moved to your wallet", timeout=25000)
    expect(page.locator("#legacy-account")).to_be_hidden()
    expect(page.locator("#proxy-balance")).to_have_text("1.2 A · 0 B")
    assert sends[-1] == "0xee0e0134"
    print("PASS  Explicit older-proxy move, cancel before confirmation and one payment", flush=True)
    page.locator("#start-l1").click()

    page.evaluate("window.walletEvents.accountsChanged([])")
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    expect(page.locator("#identity")).to_be_hidden()
    page.locator("#wallet").click()
    expect(page.locator("#account-id")).to_have_text(who)
    choose("send", 4)
    # Deleting a key from a sibling tab must invalidate an open review.
    sibling = page.context.new_page()
    sibling.goto(base)
    sibling.evaluate("localStorage.clear()")
    expect(review).to_be_hidden()
    expect(page.locator("#key-result")).to_contain_text("missing")
    expect(page.locator("#identity-origin")).to_contain_text("Key unavailable")
    expect(check).to_be_disabled()
    assert len(sends) == len(scenarios) + len(operations) + 2 and page.evaluate("localStorage.length") == 0
    sibling.close()
    page.locator("#wallet").click()
    expect(page.locator("#identity")).to_be_hidden()
    expect(page.locator("#account-id")).to_be_empty()
    print("PASS  Pending receipt recovery, key checks, shared proxy and isolated browser accounts", flush=True)


def ready(page):
    expect(page.locator("#network")).to_have_attribute("data-state", "ready", timeout=46000)


def matched(page):
    expect(page.locator("#batch-detail")).to_be_visible()
    if "#explorer/0x" in page.url:
        tx_hash = page.url.split("#explorer/")[1][:66].lower()
        expect(page.locator(".order")).to_have_attribute("data-post", tx_hash)
    expect(page.locator(".order")).to_have_attribute("data-matched", "yes", timeout=32000)


def snap(page, capture, name, full=True):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
    if capture:
        expect(page.locator("#toast")).to_be_hidden()
        page.mouse.move(2, 2)
        page.screenshot(path=str(capture / f"{name}-{page.viewport_size['width']}.png"),
                        animations="disabled", full_page=full)


def wrap(body):
    return "function executeCrossChain() {\n" + body + "\n}"


STARTER = "\n  // Write code here\n  "


def editor_test(page, code, capture):
    """Exercise the actual textarea, including typing into a freshly opened Builder."""
    caret = page.locator("#caret-position")
    reset = page.locator("#reset-function")
    expect(code).to_have_value(STARTER)
    expect(caret).to_have_text("Ln 4, Col 3")
    bottom = page.locator("#function-end").bounding_box()["y"]
    code.click()
    code.press_sequentially("l1.mint(A, ONE);")
    expect(code).to_have_value(STARTER + "l1.mint(A, ONE);")
    assert page.locator("#function-end").bounding_box()["y"] == bottom
    expect(page.locator("#function-body .comment")).to_have_text("// Write code here")
    code.press("Enter")
    expect(caret).to_have_text("Ln 5, Col 3")
    code.press_sequentially("l1.deposit(A, ONE);")
    code.press("Enter")
    code.press_sequentially("if (l2.balanceOf(A, msg.sender) >= ONE) {")
    code.press("Enter")
    expect(caret).to_have_text("Ln 7, Col 5")
    assert code.input_value().endswith("{\n    \n  }")
    code.press_sequentially("l2.transfer(A, browser, ONE);")
    snap(page, capture, "typing")
    code.press("Enter")
    expect(caret).to_have_text("Ln 8, Col 5")
    code.press("}")
    assert code.input_value().endswith("    l2.transfer(A, browser, ONE);\n  }")
    expect(caret).to_have_text("Ln 8, Col 4")
    code.press("Enter")
    expect(caret).to_have_text("Ln 9, Col 3")
    code.press("Shift+Tab")
    expect(caret).to_have_text("Ln 9, Col 3")
    page.locator("#copy-function").click()
    assert page.evaluate("navigator.clipboard.readText()") == wrap(code.input_value())
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Compiled successfully", timeout=25000)

    reset.click()
    expect(code).to_have_value(STARTER)
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Write a call")
    reset.click()
    expect(page.locator("#code-message")).to_be_empty()
    if page.viewport_size["width"] == 1440:
        code.press("Tab")
        code.press("Tab")
        code.press_sequentially("uint256 n = 1;")
        code.press("Enter")
        expect(caret).to_have_text("Ln 5, Col 7")
        code.press("Backspace")
        expect(caret).to_have_text("Ln 5, Col 5")
        code.press_sequentially("l2.balanceOf(")
        assert code.input_value().endswith("    l2.balanceOf()")
        code.press("Backspace")
        assert code.input_value().endswith("    l2.balanceOf")
        code.press("Control+a")
        page.evaluate("navigator.clipboard.writeText('first\\n  second\\nthird')")
        code.press("Control+v")
        body = "  first\n    second\n  third"
        expect(code).to_have_value(body)
        code.press("Control+a")
        code.press("Tab")
        expect(code).to_have_value("    first\n      second\n    third")
        code.press("Shift+Tab")
        expect(code).to_have_value(body)
        code.press("Control+/")
        assert code.input_value().count("//") == 3
        code.press("Control+z")
        expect(code).to_have_value(body)
        code.press("Control+Shift+z")
        assert code.input_value().count("//") == 3
        code.press("Control+a")
        page.keyboard.insert_text("l2.balanceOf(A, browser);")
        expect(code).to_have_value("  l2.balanceOf(A, browser);")
        page.evaluate("navigator.clipboard.writeText('function executeCrossChain() {\\nif (true) {\\n\\tl2.balanceOf(A, browser);\\n}\\n}')")
        code.press("Control+v")
        expect(code).to_have_value("  if (true) {\n    l2.balanceOf(A, browser);\n  }")
        code.press("Control+Home")
        expect(caret).to_have_text("Ln 2, Col 3")
        code.press("Escape")
        page.keyboard.press("Tab")
        expect(page.locator("#shortcuts")).to_be_focused()
    else:
        # A soft keyboard can submit a line break without a corresponding keydown.
        code.focus()
        code.evaluate("""el=>el.dispatchEvent(new InputEvent("beforeinput",
                        {inputType:"insertLineBreak",cancelable:true,bubbles:true}))""")
        expect(code).to_have_value(STARTER + "\n  ")
    page.locator("#shortcuts").click()
    expect(page.locator("#editor-shortcuts")).to_be_visible()
    page.locator("#editor-shortcuts button").click()
    reset.click()


def transition_test(page, base, capture, mode):
    """Compare fixed Chiado examples, including a read and a write back to zero."""
    page.locator("nav a[href='#architecture']").click()
    expect(page.locator("#architecture")).to_contain_text("You can’t deploy contracts on L2")
    page.locator("#architecture a[href='#stf']").click()
    expect(page.locator("#stf")).to_be_visible()
    expect(page.locator("#stf .lead")).to_contain_text("state transition function (STF)")
    expect(page.locator("#stf .stf-limits")).to_contain_text("eight helper calls")
    expect(page.locator("#wallet")).to_be_hidden()
    ready(page)
    sample = page.locator("#stf-example")
    if mode == "anvil":
        page.locator("#stf-choices a[href='#stf/account']").click()
        expect(sample).to_contain_text("no Chiado history")
        expect(sample.locator(".account-runs")).to_have_count(0)
        expect(sample.locator("table")).to_have_count(0)
    else:
        # These are distinct, settled batches. L1 supply is outside this table.
        cases = {
            "native": (["2 A", "0 A", "2 A", "4 A", "0", "1", "107 A", "107 A"], 1),
            "pay": (["0.8 A", "0.75 A", "0.2 A", "0.25 A", "101 A", "101 A"], 1),
            "send": (["0 A", "0 A", "0 A", "1 A", "103 A", "104 A"], 3),
            "check": (["0 A", "0 A", "1 A", "1 A", "102 A", "102 A"], 2),
            "withdraw": (["0 B", "0 B", "0 B", "0 B"], 4),
        }
        for name, (amounts, entries) in cases.items():
            choice = page.locator(f"#stf-choices a[href='#stf/{name}']")
            choice.click()
            expect(choice).to_have_attribute("aria-current", "page")
            expect(sample.locator("td")).to_have_text(amounts)
            expect(sample.locator("li")).to_have_count(entries)
            roots = sample.locator(".stf-root code").get_attribute("title").split(" → ")
            assert len(roots) == (1 if name == "check" else 2) and all(len(r) == 66 for r in roots)
            tx = sample.locator("a[href*='blockscout.com']").get_attribute("href").split("/")[-1]
            expect(sample.locator(".stf-links a").last).to_have_attribute("href", "#explorer/" + tx)
            if name == "native":
                snap(page, capture, "stf")
            if name == "check":
                expect(sample.locator("li")).to_have_text(["Read balance → 0 A", "Read balance → 1 A"])
            if name == "withdraw":
                expect(sample).to_contain_text("explicit zero")
        sample.locator(".stf-links a").last.click()
        matched(page)
        page.locator("#batch-detail a[href='#stf/withdraw']").click()
        expect(sample).to_contain_text("explicit zero")
        page.locator("#stf-choices a[href='#stf/account']").click()
        series = json.loads((Path(__file__).parent.parent / "docs/chiado-accounts.json").read_text())
        expect(sample.locator(".same-account a")).to_have_text(series["account"])
        expect(sample.locator(".account-runs code")).to_have_text(["0 A → 1 A", "1 A → 0.5 A", "0.5 A → 0 A"])
        for i, key in enumerate(("proxy", "spend", "redeem")):
            item = sample.locator(".account-runs li").nth(i)
            run = series["runs"][key]
            expect(item.locator(".row a")).to_have_attribute("href", "#explorer/" + run["post"])
            expect(item.locator(".run-proof a")).to_have_attribute("href", "https://repo.sourcify.dev/10200/" + run["program"])
        snap(page, capture, "same-account")
        if capture:
            page.locator("#stf-examples").screenshot(path=str(capture / f"sequence-{page.viewport_size['width']}.png"))
    for detail in page.locator(".stf-technical details").all():
        detail.locator("summary").click()
    expect(page.locator(".stf-technical")).to_contain_text("apply_tx")
    snap(page, capture, "rules")
    page.locator("nav a[href='#overview']").click()
    expect(page).to_have_url(base + "#overview")


def exercise(page, base, capture, mode):
    page.goto(base)
    page.evaluate("document.fonts.ready")
    expect(page.locator("nav a[href='https://github.com/filoozom/mini-eez']")).to_have_count(1)
    expect(page.locator("a[href='#swap'], a[href='#transfer'], a[href='#multicall'], a[href='#layers']")).to_have_count(0)
    expect(page.locator(".step")).to_have_count(6)
    for i, method in enumerate(["postAndVerifyBatch", "l2.balanceOf", "l1.mint", "l1.deposit", "l2.balanceOf", "l2.transfer"]):
        expect(page.locator("#step-code")).to_contain_text(method)
        page.locator("#step-advance").click()
    snap(page, capture, "home")
    transition_test(page, base, capture, mode)
    page.locator("#open-app").click()
    ready(page)
    expect(page.locator("#identity")).to_be_hidden()
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    expect(page.locator("#refresh")).to_be_enabled()
    review = page.locator("#review-function")
    if mode == "read-only":
        expect(review).to_have_text("Read-only site")
        expect(review).to_be_disabled()
    else:
        expect(review).to_have_text("Connect & review")
        expect(review).to_be_enabled()
    snap(page, capture, "builder")
    code = page.locator("#function-code")
    editor_test(page, code, capture)
    page.locator("#start-l2").click()
    expect(code).to_be_hidden()
    for action, count in (("transfer", 1), ("return", 2), ("withdraw", 1), ("release", 1), ("swap", 5)):
        page.locator(f"[data-native={action}]").click()
        expect(page.locator("#native-steps li")).to_have_count(count)
        expect(page.locator("#native-review")).to_have_text("Read-only site" if mode == "read-only" else "Connect & review")
    expect(page.locator("#native-token")).to_be_disabled()
    snap(page, capture, "native-swap")
    page.locator("#start-l1").click()
    expect(code).to_have_value(STARTER)
    expect(page.locator("[data-example]")).to_have_count(7)
    for name in ("send", "proxy", "spend", "redeem", "split", "withdraw", "check"):
        page.locator(f"[data-example={name}]").click()
        body = code.input_value()
        assert "executeCrossChain" not in body
        if name in ("send", "proxy"):
            assert "l1.mint(A, ONE)" in body and "l1.deposit(A, ONE)" in body
            assert "l2.balanceOf(A, msg.sender)" in body
            assert ("browser" if name == "send" else "start + ONE") in body
        if name == "split":
            snap(page, capture, "split")
        current_link = page.locator("#function-demo").get_attribute("href")
        page.locator("#active-guide").click()
        expect(page.locator("#guide")).to_be_visible()
        expect(page.locator(".guide-code")).to_have_text(wrap(body))
        expect(page.locator("#guide")).to_contain_text("Who can spend next?")
        expect(page.locator("#guide")).to_contain_text("What EEZ does")
        expect(page.locator("#guide")).to_contain_text("What to look for in Explorer")
        if mode != "anvil":
            assert current_link.startswith("#explorer/0x")
            expect(page.locator(".guide-heading a")).to_have_attribute("href", current_link)
        if name == "proxy":
            expect(page.locator("#guide")).to_contain_text("Every spend from the proxy")
            snap(page, capture, "proxy-guide")
        if name == "send":
            expect(page.locator("#guide")).to_contain_text("publish the batch")
        page.locator("#guide .button").last.click()
        expect(code).to_have_value(body)
    page.locator("#copy-function").click()
    full = page.evaluate("navigator.clipboard.readText()")
    assert full == wrap(code.input_value())
    code.press("Control+a")
    code.press("Backspace")
    code.press("Delete")
    expect(code).to_have_value("  ")
    expect(page.locator("#function-signature")).to_have_text("function executeCrossChain() {")
    expect(page.locator("#function-end")).to_have_text("}")
    for selector in ("#function-signature", "#function-end"):
        assert not page.locator(selector).evaluate("el=>el.isContentEditable")
    code.press("Control+v")
    assert wrap(code.input_value()) == full
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Compiled successfully", timeout=25000)
    code.fill("\n  l2.mint(A, ONE);")
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Line 3", timeout=25000)
    assert code.evaluate("el=>el.value.slice(el.selectionStart,el.selectionEnd)") == "  l2.mint(A, ONE);"
    page.locator("#reset-function").click()
    expect(code).to_have_value(STARTER)
    page.locator("#call-guide > summary").click()
    expect(page.locator("#snippets button")).to_have_count(5)
    page.locator("#snippets button").first.click()
    assert "l1.mint(A, ONE)" in code.input_value()
    page.locator("#see-interfaces").click()
    expect(page.locator("#bridge-interface")).to_contain_text("function burn(")
    expect(page.locator("#ledger-interface")).to_contain_text("function transfer(")
    page.locator("#copy-ledger").click()
    assert page.evaluate("navigator.clipboard.readText()") == page.locator("#ledger-interface").text_content()
    snap(page, capture, "interfaces")
    before = code.input_value()
    page.locator("#function-how summary").click()
    page.locator("#function-how a[href='#stf/check']").click()
    expect(page.locator("#stf-choices a[aria-current]")).to_have_text("Read balances")
    page.locator("#open-app").click()
    expect(code).to_have_value(before)
    for route in ["swap", "layers", "transfer", "multicall", "chiado"]:
        page.goto(base + "#" + route)
        expect(page).to_have_url(base + "#builder")
        expect(code).to_be_visible()
    page.locator("nav a[href='#explorer']").click()
    ready(page)
    expect(page.locator("#explorer-index")).to_be_visible()
    expect(page.locator("#inventory")).to_contain_text("L2 state matches EEZ")
    with page.expect_download() as downloaded:
        page.locator("#download").click()
    state = json.loads(downloaded.value.path().read_text())
    assert state["chainId"] == 10200
    assert all(t["covered"] for t in state["inventory"])
    assert "seed" not in state and "secret" not in state
    batches = state["batches"]
    expect(page.locator("[data-view=l1] span")).to_have_text(str(len({b["post"] for b in batches})))
    expect(page.locator("[data-view=batches] span")).to_have_text(str(len(batches)))
    snap(page, capture, "explorer")
    if not batches:
        expect(page.locator("#batches")).to_contain_text("No MinEEZ batches")
        return
    tx = next((b for b in reversed(batches) if b.get("functionAccount")), batches[-1])
    search = page.locator("#search")
    search.fill(tx["post"].upper())
    expect(page.locator(".explore-row")).to_have_count(1)
    search.fill("no matching transaction")
    expect(page.locator(".empty")).to_be_visible()
    page.locator(".empty button").click()
    for view in ("l1", "l2"):
        page.locator(f"[data-view={view}]").click()
        expect(page.locator(f".row-type.on-{view}").first).to_be_visible()
    search.fill(tx["post"])
    expect(page.locator(".explore-row")).to_have_count(len(tx["entries"]))
    page.locator(".explore-row").first.click()
    matched(page)
    expect(page.locator(".focused details[open]")).to_contain_text("Root before")
    expect(page.locator(".l1-receipt")).to_contain_text("Gas used")
    expect(page.locator(".event[data-entry]")).to_have_count(len(tx["entries"]))
    expect(page.locator(".event[data-event=posted]")).to_have_count(1)
    page.locator(".focused summary").click()
    snap(page, capture, "batch")
    with page.expect_download() as downloaded:
        page.locator(".deeper button").click()
    evidence = json.loads(downloaded.value.path().read_text())
    assert evidence["receipt"]["hash"] == tx["post"] == evidence["batch"]["post"]
    assert evidence["receipt"]["blockHash"] == tx["blockHash"]
    page.locator(".deeper summary").last.click()
    expect(page.locator(".raw-logs dl")).to_have_count(len(evidence["receipt"]["logs"]))
    page.goto(base + "#activity/1")
    matched(page)
    expect(page.locator(".detail-title")).to_contain_text("Batch 1")
    page.goto(base + "#explorer/" + tx["post"] + "/999")
    expect(page.locator("#batch-detail")).to_contain_text("No matching entry")
    page.goto(base + "#explorer/address/" + tx["wallet"])
    expect(search).to_have_value(tx["wallet"])
    if page.viewport_size["width"] == 1440:
        search.fill("")
        expect(page).to_have_url(base + "#explorer")
        page.locator("#refresh-activity").click()
        ready(page)
        expect(search).to_have_value("")
        if mode != "anvil":
            # Use the same wallet across three contracts. Only the last one
            # releases tokens. The browser does not need to be connected.
            series = json.loads((Path(__file__).parent.parent / "docs/chiado-accounts.json").read_text())
            history = series["runs"]
            page.goto(base + "#explorer/" + history["proxy"]["post"])
            matched(page)
            expect(page.locator(".balance-list")).to_contain_text("0 A → 1 A")
            page.locator(".control-note a").filter(has_text="Inspect the next function").click()
            matched(page)
            expect(page).to_have_url(base + "#explorer/" + history["spend"]["post"])
            expect(page.locator(".balance-list")).to_contain_text("1 A → 0.5 A")
            expect(page.locator(".l1-receipt")).to_contain_text("Only the function is new")
            snap(page, capture, "spend-receipt")
            page.locator(".l1-receipt a").filter(has_text="Next function").click()
            matched(page)
            expect(page).to_have_url(base + "#explorer/" + history["redeem"]["post"])
            expect(page.locator(".order")).to_contain_text("Released 0.5 A")
            # Find the five-call exchange from the digest displayed at review.
            page.goto(base + "#explorer/l2")
            search.fill(history["swap"]["digest"])
            expect(page.locator(".explore-row")).to_have_count(1)
            page.locator(".explore-row").first.click()
            matched(page)
            expect(page.locator(".focused details[open]")).to_contain_text(history["swap"]["digest"])
            expect(page.locator(".signed-calls li")).to_have_count(5)
            expect(page.locator(".signed-calls")).to_contain_text("amount returned by step 3")
            page.locator(".focused summary").click()
            snap(page, capture, "exchange-receipt")
            page.goto(base + "#explorer/" + history["transfer"]["post"])
            matched(page)
            expect(page.locator(".detail-title")).to_contain_text("ML-DSA transfer")
            expect(page.locator(".l1-receipt .panel-note")).to_contain_text("postSwap")
            expect(page.locator(".balance-list")).to_contain_text("1 A → 3 A")
            # The historical guide and the original router stay readable.
            older = json.loads((Path(__file__).parent.parent / "docs/chiado-examples.json").read_text())["runs"]
            page.goto(base + "#explorer/" + older["proxy"]["post"])
            matched(page)
            page.locator(".control-note a").click()
            matched(page)
            expect(page.locator(".detail-title")).to_contain_text("Wallet proxy transfer")
            expect(page.locator(".l1-receipt")).to_contain_text("pay")
        # A bad L1 response cannot override a verified L2 replay. No submission on retry.
        def damaged(route):
            response = route.fetch()
            route.fulfill(response=response, json={**response.json(), "hash": "0x" + "00"*32})
        page.route("**/api/receipt?*", damaged, times=1)
        page.goto(base + "#explorer/" + tx["post"])
        expect(page.locator(".trace-warning")).to_be_visible(timeout=32000)
        expect(page.locator(".event[data-event=posted]")).to_have_count(0)
        expect(page.locator(".event[data-entry]")).to_have_count(len(tx["entries"]))
        page.locator(".trace-warning button").click()
        matched(page)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--anvil", action="store_true", help="Submit only through the disposable local test wallet")
    mode.add_argument("--read-only", action="store_true", help="Check the keyless Compose UI on Chiado")
    mode.add_argument("--signed-preview", action="store_true", help="Check a signing-enabled host without a wallet")
    parser.add_argument("--capture", type=Path)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    base = "http://127.0.0.1:" + str(args.port or (4189 if args.anvil else 8080 if args.read_only else 4188)) + "/"
    view = "anvil" if args.anvil else "signed" if args.signed_preview else "read-only"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_BIN"), args=[
            "--disable-dev-shm-usage", "--disable-background-networking"])
        for width, height in [(1440, 960), (390, 844), (320, 660), (810, 950)]:
            context = browser.new_context(viewport={"width": width, "height": height},
                                          permissions=["clipboard-read", "clipboard-write"])
            page = context.new_page()
            page.set_default_timeout(12000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda msg: errors.append(msg.text) if "content security policy" in msg.text.lower() else None)
            page.on("request", lambda r: None if r.url.startswith((base, "blob:" + base)) and
                    (args.anvil or r.method == "GET") else errors.append(r.url))
            exercise(page, base, args.capture, view)
            if args.anvil and width == 1440:
                wallet_test(page, base, args.capture)
            assert not errors, errors
            print(f"PASS  {width}px · STF, Solidity editor, seven guides, L1/L2 explorer and export", flush=True)
            context.close()
        browser.close()


if __name__ == "__main__":
    main()
