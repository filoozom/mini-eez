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
    delay_receipt = True

    def provider(req):
        method = req["method"]
        if method in ("eth_requestAccounts", "eth_accounts"):
            return [user]
        if method == "eth_getTransactionReceipt" and delay_receipt:
            return None
        assert method in ("eth_chainId", "eth_call", "eth_getCode", "eth_sendTransaction", "eth_getTransactionReceipt")
        if method == "eth_sendTransaction":
            tx = req["params"][0]
            assert tx["to"].lower() in {deployment[k].lower() for k in ("gateway", "payments", "functions")}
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
    # A hash-only navigation would keep the previous document without the injected provider.
    page.goto("about:blank")
    page.goto(base + "#chiado")
    expect(page.locator("#network-name")).to_have_text("Local Anvil")
    expect(page.locator("#submit-swap")).to_have_text("Connect wallet")
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    expect(page.locator("#identity-origin")).to_contain_text("Created in this session")
    address = page.locator("#account-id").inner_text()
    assert len(address) == 42 and address.startswith("0x") and address.lower() != user.lower()
    page.locator("#copy-address").click()
    assert page.evaluate("window.copied") == address
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.locator("#check-key").click()
    expect(page.locator("#key-result")).to_contain_text("Key verified")
    assert not sends and not requests
    accounts = {}
    for origin in ("user", "demo"):
        page.locator(f"[data-account={origin}]").click()
        accounts[origin] = page.locator("#account-id").get_attribute("title")
        expect(page.locator("#account-id")).to_have_text(accounts[origin])
        expect(page.locator("#check-key")).to_be_visible(visible=origin == "user")
        expect(page.locator("#send-tokens")).to_be_visible()
        if origin == "demo":
            page.locator("#send-tokens").click()
            expect(page.locator("#account-id")).to_have_text(accounts["user"])
            page.locator("#transfer-faucet").click()
            expect(page.locator("#fund-description")).to_contain_text(accounts["user"])
            page.keyboard.press("Escape")
            page.locator("#swap-tokens").click()
            expect(page.locator("#account-id")).to_have_text(accounts["demo"])
        before = int(page.locator("#balance-a").get_attribute("title"))
        page.locator("#faucet").click()
        expect(page.locator("#fund-description")).to_contain_text(accounts[origin])
        expect(page.locator("#fund-note")).to_contain_text("cannot recover" if origin == "user" else "another browser")
        expect(page.locator(".fund-cost")).to_contain_text("No ML-DSA")
        page.locator("#fund-amount").fill("250")
        page.locator("#fund-form button").click()
        if origin == "user":
            expect(page.locator("#progress")).to_contain_text("Waiting for the wallet")
            expect(page.locator("#trace-title")).to_have_text("Deposit path")
            pending = page.evaluate("Object.entries(sessionStorage).filter(([k])=>k.startsWith('eez-mini:pending:'))")
            assert len(pending) == 1
            assert set(json.loads(pending[0][1])) == {"kind", "amount", "expected", "hash"}
            page.reload()
            delay_receipt = False
            expect(page.locator("#wallet")).to_have_text("Connect wallet")
            page.locator("#wallet").click()
            expect(page.locator("#check-pending")).to_be_enabled()
            expect(page.locator("#identity-origin")).to_contain_text("Saved in this browser")
            expect(page.locator("#account-id")).to_have_text(address)
            expect(page.locator("#faucet")).to_be_disabled()
            page.locator("#check-pending").click()
        expect(page.locator("#progress")).to_contain_text("Deposit settled")
        expect(page.locator("#check-pending")).to_be_hidden()
        assert not page.evaluate("Object.keys(sessionStorage).some(k=>k.startsWith('eez-mini:pending:'))")
        page.locator("#trade .max").click()
        expect(page.locator("#amount")).to_have_value(str(before + 250))
        for value in ("0", "1.0000000000000000001", "1e2", "-2", str(before + 251), "0.000000000000000001"):
            page.locator("#amount").fill(value)
            expect(page.locator("#submit-swap")).to_be_disabled()
        page.locator("#amount").fill("100")
        page.locator("#authorization summary").click()
        expect(page.locator("#wallet-call")).to_contain_text("postSwap" if origin == "user" else "postAndSwap")
        expect(page.locator("#gateway-address")).to_have_text(deployment["gateway"])
        expect(page.locator("#allowances")).to_contain_text("approves exactly 100 A")
        expect(page.locator("#allowances")).to_contain_text(page.locator("#quote").get_attribute("title") + " B")
        expect(page.locator("#allowances")).to_contain_text(page.locator("#min-out").get_attribute("title") + " B")
        expect(page.locator("#signing-notice")).to_be_visible(visible=origin == "user")
        if capture:
            page.screenshot(path=str(capture / f"mineez-signed-{origin}.png"), full_page=True)
        page.locator("#authorization summary").click()
        page.locator("#submit-swap").click()
        expect(page.locator("#progress")).to_contain_text("Swap settled")
        expect(page.locator("#backing")).to_have_text("Matched")
        expect(page.locator("#trace-status")).to_have_text("Settled")
    assert len(sends) == 4 and len(set(sends)) == 3
    page.locator("#last-result a").click()
    expect(page.locator(".batch[open] h3")).to_have_count(4)
    assert "#activity/" in page.url
    page.reload()
    expect(page.locator("#network-name")).to_have_text("Local Anvil")
    expect(page.locator(".batch[open] h3")).to_have_count(4)
    page.locator("#open-app").click()
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    expect(page.locator("#balance-a")).to_have_text("150")
    expect(page.locator("#account-id")).to_have_attribute("title", accounts["user"])
    # A new profile with the same Ethereum account should only share the L1 contract.
    other = page.context.browser.new_page(viewport={"width": 390, "height": 844})
    install_wallet(other)
    other.goto(base + "#transfer")
    expect(other.locator("#review-transfer")).to_have_text("Connect wallet")
    other.locator("#send-to").fill(address)
    other.locator("#send-amount").fill("1")
    other.locator("#review-transfer").click()
    expect(other.locator("#review-transfer")).to_have_text("Review transfer")
    expect(other.locator("#send-amount")).to_have_value("1")
    expect(other.locator("#send-to")).to_have_value(address)
    expect(other.locator("#send")).to_be_hidden()
    assert len(sends) == 4
    other.locator("#swap-tokens").click()
    expect(other.locator("#faucet")).to_be_enabled()
    expect(other.locator("#account-id")).not_to_have_attribute("title", accounts["user"])
    expect(other.locator("#balance-a")).to_have_text("0")
    other.locator("[data-account=demo]").click()
    expect(other.locator("#account-id")).to_have_attribute("title", accounts["demo"])
    expect(other.locator("#balance-a")).to_have_text(str(before + 150))
    other.locator("[data-account=user]").click()
    other.locator("#copy-address").click()
    destination = other.evaluate("window.copied")
    assert destination == other.locator("#account-id").inner_text() and destination != address
    for width in (320, 390, 810):
        other.set_viewport_size({"width":width,"height":844})
        assert other.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expect(other.locator("#account-id")).to_have_text(destination)
        assert other.locator("#identity .actions").evaluate(
            """el => new Set([...el.children].map(button => button.offsetTop)).size === 1
                && [...el.children].every(button => button.scrollWidth <= button.clientWidth)"""
        ), width
        if capture:
            other.screenshot(path=str(capture / f"mineez-identity-{width}.png"))
    other.set_viewport_size({"width":390,"height":844})
    page.locator("#check-key").click()
    expect(page.locator("#key-result")).to_contain_text("Key verified")
    if capture:
        page.screenshot(path=str(capture / "mineez-account.png"))
    page.locator("#send-tokens").click()
    page.locator("#send-max").click()
    expect(page.locator("#send-amount")).to_have_value("150")
    requests.clear()
    for invalid in ("0xab", "0x" + "00"*20, address, accounts["demo"], deployment["gateway"], deployment["payments"]):
        page.locator("#send-to").fill(invalid)
        page.locator("#review-transfer").click()
        expect(page.locator("#send-error")).not_to_be_empty()
    page.locator("#send-to").fill(destination)
    for invalid in ("0", "151", "-1", "1.0000000000000000001", "1e2"):
        page.locator("#send-amount").fill(invalid)
        page.locator("#review-transfer").click()
        expect(page.locator("#send-error")).not_to_be_empty()
    page.locator("#send-amount").fill("5.125")
    if capture:
        page.screenshot(path=str(capture / "mineez-transfer.png"), full_page=True)
    page.locator("#review-transfer").click()
    expect(page.locator("#send-total")).to_have_text("5.125 A")
    expect(page.locator("#send-recipient")).to_have_text(destination)
    expect(page.locator("#send-from")).to_have_text(address)
    page.keyboard.press("Escape")
    expect(page.locator("#send")).to_be_hidden()
    assert len(sends) == 4 and not requests

    for token, quantity in [("A", "5.125"), ("B", "0.000000000000000001")]:
        page.locator("#send-tokens").click()
        page.locator("[data-token=B]").click()
        page.locator("#send-to").fill(destination)
        page.locator("#send-amount").fill(quantity)
        page.locator("#review-transfer").click()
        expect(page.locator("#send-total")).to_have_text(quantity+" B")
        if token == "A":
            page.locator("#edit-transfer").click()
            page.locator("[data-token=A]").click()
            page.locator("#review-transfer").click()
            expect(page.locator("#send-total")).to_have_text(quantity+" A")
            delay_receipt = True
            if capture:
                page.screenshot(path=str(capture / "mineez-send.png"))
        page.locator("#confirm-transfer").click()
        if delay_receipt:
            expect(page.locator("#progress")).to_contain_text("Waiting for the wallet")
            expect(page.locator("#send-amount")).to_be_disabled()
            page.reload()
            delay_receipt = False
            page.locator("#wallet").click()
            expect(page.locator("#review-transfer")).to_be_disabled()
            expect(page.locator("#identity #check-pending")).to_be_in_viewport()
            page.locator("#check-pending").click()
        expect(page.locator("#progress")).to_contain_text("Transfer settled")
        expect(page.locator("#send-amount")).to_have_value("")
        expect(page.locator("#send-to")).to_have_value("")
        expect(page.locator("#trace-title")).to_have_text("Transfer receipt")
        expect(page.locator("#last-result .recipient-id")).to_have_text(destination.lower())
        expect(page.locator("#trace-description")).to_contain_text(quantity+" "+token)
        other.locator("#refresh").click()
        expect(other.locator("#balance-"+token.lower())).to_have_attribute("title",quantity)

    assert len(sends) == 6 and sends[-1] == sends[-2] == "0x68c2a86f"
    expect(page.locator("#balance-a")).to_have_text("144.875")
    page.locator("#last-result a").click()
    expect(page.locator(".batch[open]")).to_contain_text("L2 transfer")
    expect(page.locator(".batch[open]")).to_contain_text(destination.lower())
    page.locator("#search").fill(destination)
    expect(page.locator(".batch")).to_have_count(2)
    page.locator("#open-app").click()
    other.locator("#send-tokens").click()
    other.locator("#send-to").fill(address)
    other.locator("#send-max").click()
    other.locator("#review-transfer").click()
    expect(other.locator("#send-total")).to_have_text("5.125 A")
    assert other.locator("#send").evaluate("el=>el.scrollWidth <= el.clientWidth")
    if capture:
        other.screenshot(path=str(capture / "mineez-send-mobile.png"))
    other.keyboard.press("Escape")
    # A normal ML-DSA transfer credits the wallet's counterfactual spending address.
    page.locator("#send-tokens").click()
    page.locator("[data-token=A]").click()
    page.locator("#send-mine").click()
    expect(page.locator("#send-to")).to_have_value(user)
    page.locator("#send-amount").fill("20")
    page.locator("#review-transfer").click()
    expect(page.locator("#send-recipient-label")).to_contain_text("wallet proxy")
    proxy = page.locator("#send-recipient").inner_text()
    assert proxy.lower() not in (user.lower(),address.lower(),accounts["demo"].lower())
    assert user.lower() in page.locator("#send-review").inner_text().lower()
    assert rpc("eth_getCode",[proxy,"latest"]) == "0x"
    if capture:
        page.screenshot(path=str(capture / "mineez-pay-wallet.png"))
    page.locator("#confirm-transfer").click()
    expect(page.locator("#progress")).to_contain_text("Transfer settled")
    assert sends[-1] == "0x68c2a86f" and rpc("eth_getCode",[proxy,"latest"]) == "0x"
    # The second profile can spend that same balance with the same Chiado wallet.
    other.locator("#refresh").click()
    other.locator("[data-source=proxy]").click()
    expect(other.locator("#account-id")).to_have_text(proxy)
    expect(other.locator("#send-balance")).to_have_text("Balance 20 A")
    expect(other.locator("#check-key")).to_be_hidden()
    other.locator("#send-mine").click()
    expect(other.locator("#send-to")).to_have_value(destination)
    other.locator("#send-amount").fill("2")
    other.locator("#review-transfer").click()
    expect(other.locator("#send-authorization")).to_contain_text("No ML-DSA")
    other.locator("#confirm-transfer").click()
    expect(other.locator("#progress")).to_contain_text("Transfer settled")
    expect(other.locator("#send-balance")).to_have_text("Balance 18 A")
    assert rpc("eth_getCode",[proxy,"latest"]) != "0x"
    other.locator("[data-source=user]").click()
    expect(other.locator("#send-balance")).to_have_text("Balance 7.125 A")
    page.locator("#refresh").click()
    page.locator("#multicall-tokens").click()
    expect(page.locator("#example")).to_be_hidden()
    expect(page.locator("#account-id")).to_have_text(proxy)
    expect(page.locator("#send-balance")).to_have_text("Balance 18 A")
    page.locator("#send-to").fill(destination)
    page.locator("#send-second").fill(destination)
    page.locator("#send-amount").fill("10")
    page.locator("#review-transfer").click()
    expect(page.locator("#send-error")).to_contain_text("different recipients")
    page.locator("#second-type").select_option("wallet")
    page.locator("#send-second").fill(rpc("eth_accounts")[6])
    for width in (320,390,810,1440):
        page.set_viewport_size({"width":width,"height":920})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"),width
        if capture and width in (390,1440):
            page.screenshot(path=str(capture / f"mineez-multicall-{width}.png"),full_page=True)
    page.locator("#review-transfer").click()
    expect(page.locator("#send-total")).to_have_text("12.875 A")
    expect(page.locator("#send-review")).to_contain_text("First payment · 2.875 A")
    expect(page.locator("#send-review")).to_contain_text("Second payment · 10 A")
    if capture:
        page.screenshot(path=str(capture / "mineez-multicall-review.png"))
    page.locator("#confirm-transfer").click()
    expect(page.locator("#progress")).to_contain_text("Multicall settled")
    expect(page.locator("#send-balance")).to_have_text("Balance 5.125 A")
    expect(page.locator("#trace li")).to_have_count(8)
    expect(page.locator("#trace li").last).to_contain_text("5.125 A")
    if capture:
        page.screenshot(path=str(capture / "mineez-multicall-receipt.png"),full_page=True)
    page.locator("#last-result a").click()
    expect(page.locator(".batch[open]")).to_contain_text("L1 multicall")
    expect(page.locator(".batch[open]")).to_contain_text("8 of 8 applied")
    expect(page.locator(".batch[open]")).to_contain_text("7.125 A + 2.875 A")
    expect(page.locator(".batch[open] h3")).to_have_count(8)
    page.locator("#open-app").click()
    # A keyless host can help the recipient check ownership without an attester.
    def keyless(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "readOnly": True})

    other.route("**/api/state*", keyless)
    other.route("**/api/attest*", lambda route: route.abort())
    other.reload()
    other.locator("#wallet").click()
    expect(other.locator("#account-id")).to_have_text(destination)
    expect(other.locator("#send-form")).to_be_visible()
    expect(other.locator("#review-transfer")).to_be_disabled()
    expect(other.locator("#session-description")).to_contain_text("read-only")
    expect(other.locator("#faucet")).to_be_disabled()
    expect(other.locator("#submit-swap")).to_be_disabled()
    other.locator("#check-key").click()
    expect(other.locator("#key-result")).to_contain_text("Key verified")
    other.evaluate("localStorage.clear()")
    other.locator("#check-key").click()
    expect(other.locator("#key-result")).to_contain_text("missing")
    assert other.evaluate("localStorage.length") == 0
    other.close()
    assert len(sends) == 9
    page.locator(".app-actions [href='#builder']").click()
    editor = page.locator("#function-code")
    page.locator("[data-example=split]").click()
    expect(editor).to_have_value("  l1.mint(A, 2 * ONE);\n  l1.deposit(A, 2 * ONE);\n\n"
                                 "  uint256 n = l2.balanceOf(A, msg.sender);\n  l2.transfer(A, browser, n / 2);\n"
                                 "  l2.transfer(A, walletProxy, n - n / 2);\n  require(l2.balanceOf(A, msg.sender) == 0);")
    page.locator("#review-function").click()
    expect(page.locator("#review-count")).to_contain_text("5 synchronous L2 calls", timeout=25000)
    review = page.locator("#function-review")
    expect(review).to_contain_text("Expected balance of this run’s account is 2 A")
    expect(review).to_contain_text("Send 1 A to your browser account")
    expect(review).to_contain_text("Send 1 A to your wallet proxy")
    expect(review).to_contain_text(proxy)
    expect(review).to_contain_text(address)
    assert len(sends) == 9
    if capture:
        page.screenshot(path=str(capture / "mineez-function-review.png"))
    page.locator("#function-source > summary").click()
    expect(page.locator("#source-files")).to_contain_text(editor.input_value())
    page.locator("#function-review .cancel").click()
    expect(review).to_be_hidden()
    editor.fill("  l1.deposit(A, ONE);")
    page.locator("#review-function").click()
    expect(page.locator("#code-message")).to_contain_text("Mint enough", timeout=25000)
    assert len(sends) == 9
    page.locator("[data-example=split]").click()
    page.locator("#review-function").click()
    expect(review).to_be_visible(timeout=25000)
    submitted = editor.input_value()
    delay_receipt = True
    page.locator("#deploy-function").click()
    expect(page.locator("#progress")).to_contain_text("Waiting for the wallet")
    pending = page.evaluate("Object.entries(sessionStorage).filter(([k])=>k.startsWith('eez-mini:pending:'))")
    assert len(pending) == 1
    recovered = json.loads(pending[0][1])
    assert recovered["kind"] == "solidity" and recovered["source"] == "function executeCrossChain() {\n"+submitted+"\n}"
    assert len(sends) == 10
    page.reload()
    delay_receipt = False
    page.locator("#wallet").click()
    expect(page.locator("#function-status #check-pending")).to_be_enabled()
    expect(page.locator("#review-function")).to_be_disabled()
    page.locator("#check-pending").click()
    expect(page.locator("#function-receipt")).to_contain_text("Balance reads returned 2 A → 0 A", timeout=25000)
    expect(editor).to_have_value(submitted, timeout=25000)
    assert not page.evaluate("Object.keys(sessionStorage).some(k=>k.startsWith('eez-mini:pending:'))")
    assert len(sends) == 10 and sends[-1] == "0xec2c0c4e"
    if capture:
        page.screenshot(path=str(capture / "mineez-function-result.png"), full_page=True)
    page.locator("#function-receipt a").first.click()
    expect(page.locator(".batch[open]")).to_contain_text("Solidity function")
    expect(page.locator(".batch[open]")).to_contain_text("5 of 5 applied")
    expect(page.locator(".batch[open]")).to_contain_text("L2 balance returned 2 A")
    expect(page.locator(".batch[open] .function-trace li")).to_have_count(6)
    page.locator("#open-app").click()
    page.locator("#send-tokens").click()
    page.locator("#open-cross").click()
    for direction, result in (("release", "Tokens released"), ("return", "Tokens returned")):
        page.locator("#direction").select_option(direction)
        page.locator("#move-amount").fill("0.25")
        page.locator("#build-review").click()
        expect(page.locator("#build-review")).to_have_text("Sign & move tokens")
        page.locator("#build-review").click()
        expect(page.locator("#build-flow")).to_contain_text(result, timeout=15000)
    assert len(sends) == 12
    page.locator("#swap-tokens").click()
    print("PASS  Solidity editor, deployed split, receipt replay and two-way proxy custody", flush=True)
    page.evaluate("window.walletEvents.accountsChanged([])")
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    expect(page.locator("#faucet")).to_be_disabled()
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    # Clearing site data in a second tab must invalidate an open send review.
    page.locator("#send-tokens").click()
    page.locator("#send-to").fill(destination)
    page.locator("#send-amount").fill("1")
    page.locator("#review-transfer").click()
    expect(page.locator("#send-total")).to_have_text("1 A")
    sibling = page.context.new_page()
    sibling.goto(base)
    sibling.evaluate("localStorage.clear()")
    expect(page.locator("#send")).to_be_hidden()
    expect(page.locator("#key-result")).to_contain_text("missing")
    expect(page.locator("#identity-origin")).to_contain_text("Key unavailable")
    for selector in ("#review-transfer", "#submit-swap", "#faucet", "#transfer-faucet"):
        expect(page.locator(selector)).to_be_disabled()
    assert len(sends) == 12 and page.evaluate("localStorage.length") == 0
    sibling.close()
    page.locator("#wallet").click()
    expect(page.locator("#submit-swap")).to_have_text("Connect wallet")
    expect(page.locator("#identity")).to_be_hidden()
    expect(page.locator("#account-id")).to_be_empty()
    print("PASS  Twelve Anvil approvals, receipt recovery, wallet proxy control across profiles and eight-call top-up")


def exercise(page, base, capture):
    def snap(name):
        page.evaluate("document.fonts.ready")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
        if capture:
            page.screenshot(path=str(capture / f"eez-{name}-{page.viewport_size['width']}.png"), full_page=True)

    assert page.goto(base).ok
    expect(page.locator("#step-title")).to_have_text("Release A from the vault")
    assert page.title().startswith("MinEEZ")
    expect(page.locator("header .brand")).to_have_text("MinEEZ")
    expect(page.locator("nav .source")).to_have_attribute("href", "https://github.com/filoozom/mini-eez")
    expect(page.locator("#auth-type")).to_have_text("ML-DSA-44")
    expect(page.locator(".questions details[open]")).to_contain_text("cannot recover")
    snap("overview")
    page.locator(".pitch a[href='#transfer']").click()
    expect(page.locator("#send-tokens")).to_have_attribute("aria-current", "page")
    expect(page.locator("#send-form")).to_be_visible()
    expect(page.locator("#trade")).to_be_hidden()
    expect(page.locator("#state-root")).to_be_enabled(timeout=46000)
    expect(page.locator("#trace-title")).to_have_text("Transfer path")
    expect(page.locator("#trace li")).to_have_count(3)
    expect(page.locator("#send-to")).to_be_enabled()
    expect(page.locator("#send-max")).to_be_disabled()
    snap("transfer")
    page.locator(".app-actions [href='#builder']").click()
    editor = page.locator("#function-code")
    expect(editor).to_have_value("")
    expect(page.locator("#highlight")).to_contain_text("// Write code here")
    for selector, text in (("#function-signature","function executeCrossChain() {"), ("#function-end","}")):
        expect(page.locator(selector)).to_have_text(text)
        assert page.locator(selector).evaluate("el => !el.isContentEditable && el.tagName === 'CODE'")
    expect(page.locator("#workshop")).to_be_hidden()
    snap("builder")
    page.locator("#snippets button").first.click()
    page.locator("#snippets button").nth(1).click()
    page.locator("#snippets button").nth(3).click()
    assert editor.input_value() == "  l1.mint(A, ONE);\n  l1.deposit(A, ONE);\n  l2.transfer(A, browser, ONE);"
    page.locator("#snippets button").nth(2).click()
    page.locator("#snippets button").nth(2).click()
    assert "uint256 n2 = l2.balanceOf(A, msg.sender);" in editor.input_value()
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Compiled successfully", timeout=25000)
    editor.fill("\n  l2.mint(A, ONE);")
    page.locator("#check-code").click()
    expect(page.locator("#code-message")).to_contain_text("Line 3", timeout=25000)
    expect(page.locator("#code-message")).to_contain_text("l1.mint")
    page.locator("#reset-function").click()
    expect(editor).to_have_value("")
    editor.evaluate("""el => {
        const data = new DataTransfer()
        data.setData('text/plain','function executeCrossChain() {\\n  if (true) { l2.balanceOf(A, browser); }\\n}')
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}))
    }""")
    expect(editor).to_have_value("  if (true) { l2.balanceOf(A, browser); }")
    editor.press("Control+a")
    editor.press("Backspace")
    editor.press("Backspace")
    editor.press("Delete")
    expect(editor).to_have_value("")
    expect(page.locator("#function-signature")).to_have_text("function executeCrossChain() {")
    expect(page.locator("#function-end")).to_have_text("}")
    page.locator("[data-example=split]").click()
    assert editor.bounding_box()["width"] > 230
    snap("solidity")
    page.locator("#see-interfaces").click()
    expect(page.locator("#ledger-interface")).to_contain_text("function balanceOf")
    expect(page.locator("#bridge-interface")).to_contain_text("function burn")
    expect(page.locator("#ledger-interface")).not_to_contain_text("view")
    assert page.locator(".interface-grid pre").evaluate_all("els => els.every(el => el.scrollWidth <= el.clientWidth)")
    snap("interfaces")
    page.locator("nav a[href='#architecture']").click()
    page.locator("[data-route=demo]").click()
    expect(page.locator("#auth-description")).to_contain_text("without an ML-DSA signature")
    expect(page.locator(".step")).to_have_count(4)
    for _ in range(3):
        page.locator("#step-advance").click()
    expect(page.locator("#step-title")).to_have_text("Read the new balance")
    page.locator(".legend-bar a").click()
    expect(page.locator("#download")).to_be_enabled(timeout=46000)
    expect(page.locator("#activity-intro")).to_contain_text("through block")
    snap("activity")
    with page.expect_download() as downloaded:
        page.locator("#download").click()
    output = json.loads(downloaded.value.path().read_text())
    assert output["chainId"] == 10200 and output["live"] and all(item["covered"] for item in output["inventory"])
    assert "seed" not in json.dumps(output).lower()
    if not output.get("localTest") and output["rollupId"] == 5:
        recorded = Path(__file__).resolve().parents[1] / "docs/chiado-payments.json"
        topup = json.loads(recorded.read_text())["actions"]["topup"]
        tx = topup["transactionHash"]
        page.locator("header .brand").click()
        page.locator(".pitch a[href='#multicall']").click()
        expect(page.locator("#example")).to_be_visible()
        expect(page.locator("#wallet-info")).to_contain_text("Payment router")
        expect(page.locator("#example td")).to_have_text([
            "0.75 A", "−0.75 A", "0 A", "0.25 A", "+0.25 A", "0.5 A", "0 A", "+0.5 A", "0.5 A"])
        expect(page.locator("#example-block")).to_have_attribute("href", "https://gnosis-chiado.blockscout.com/tx/"+tx)
        snap("multicall")
        page.locator("#example-inspect").click()
        assert page.url.endswith("#activity/"+tx)
        expect(page.locator(".batch[open] h3")).to_have_count(8)
        expect(page.locator(".batch[open]")).to_contain_text(topup["settledRoot"])
        expect(page.locator(".batch[open] dd").filter(has_text="ExecutionConsumed")).to_have_count(8)
        snap("calls")
        page.locator("nav a[href='#activity']").click()
        expect(page.locator(".batch[open]")).to_have_count(0)
    if output["batches"]:
        latest = output["batches"][-1]
        page.locator("#search").fill(latest["post"])
        expect(page.locator(".batch")).to_have_count(1)
        page.locator(".batch > summary").click()
        expect(page.locator(".batch-body")).to_be_visible()
        snap("batch")
    page.locator("#search").fill("no matching transaction")
    expect(page.locator(".empty")).to_contain_text("No matching batches")
    page.locator("#open-app").click()
    expect(page.locator("#state-root")).to_have_attribute("title",output["root"])
    expect(page.locator("#balance-a")).to_have_text("—")
    expect(page.locator("[data-network], #networks, #reset-session, #stale")).to_have_count(0)
    snap("swap")
    expect(page.locator("#send-tokens")).to_be_in_viewport()
    page.locator("#send-tokens").click()
    expect(page.locator("#send-form")).to_be_visible()
    page.go_back()
    expect(page.locator("#trade")).to_be_visible()
    expect(page.locator("#account-note")).to_contain_text("cannot recover")
    page.locator("#amount").fill("10")
    page.locator("#authorization summary").click()
    expect(page.locator("#allowances")).to_contain_text("approves exactly 10 A")
    expect(page.locator("#wallet-call")).to_contain_text("postSwap")
    snap("signatures")
    page.locator("#authorization summary").click()
    for value in ("100", "1000", "1000000", "0.00000000001"):
        page.locator("#amount").fill(value)
        assert page.locator("#quote").evaluate("""el => {
            const text = document.createRange()
            text.selectNodeContents(el)
            return text.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth + 1
        }"""), (value, page.viewport_size)
    page.locator("[data-account=demo]").click()
    expect(page.locator("#trace li")).to_have_count(4)
    page.locator("[data-account=user]").click()
    expect(page.locator("#trace li")).to_have_count(5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--anvil", action="store_true")
    mode.add_argument("--read-only", action="store_true", help="Check the keyless Compose UI on Chiado")
    parser.add_argument("--capture", type=Path)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    base = "http://127.0.0.1:" + str(args.port or (4189 if args.anvil else 8080 if args.read_only else 4188)) + "/"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_BIN"), args=[
            "--disable-dev-shm-usage", "--disable-background-networking"])
        for width, height in [(1440, 960), (390, 844), (320, 660), (810, 950)]:
            context = browser.new_context(viewport={"width": width, "height": height})
            page = context.new_page()
            page.set_default_timeout(10000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda r: None if r.url.startswith((base, "blob:" + base)) else errors.append(r.url))
            exercise(page, base, args.capture)
            if args.anvil and width == 1440:
                wallet_test(page, base, args.capture)
            if not args.anvil:
                page.goto(base + "#chiado")
                expect(page.locator("#submit-swap")).to_have_text("Chiado is read-only", timeout=46000)
                expect(page.locator("#submit-swap")).to_be_disabled()
                expect(page.locator("#wallet")).to_have_text("Connect wallet")
                expect(page.locator("#refresh")).to_be_enabled()
                expect(page.locator("#faucet")).to_be_disabled()
                expect(page.locator("#state-root")).to_be_enabled()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if args.capture:
                    page.screenshot(path=str(args.capture / f"eez-read-only-{width}.png"), full_page=True)
            assert not errors, errors
            print(f"PASS  {width}px · overview, Solidity editor, L2 interfaces, Chiado replay, search, live quote and export", flush=True)
            context.close()
        browser.close()


if __name__ == "__main__":
    main()
