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
        assert method in ("eth_chainId", "eth_call", "eth_sendTransaction", "eth_getTransactionReceipt")
        if method == "eth_sendTransaction":
            tx = req["params"][0]
            assert tx["to"].lower() == deployment["gateway"].lower()
            assert tx["from"] == user and tx["value"] == "0x0"
            sends.append(tx["data"][:10])
            tx["gas"] = "0x500000"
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
        page.locator(".max").click()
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
    other.goto(base + "#swap")
    other.locator("#wallet").click()
    expect(other.locator("#faucet")).to_be_enabled()
    expect(other.locator("#account-id")).not_to_have_attribute("title", accounts["user"])
    expect(other.locator("#balance-a")).to_have_text("0")
    other.locator("[data-account=demo]").click()
    expect(other.locator("#account-id")).to_have_attribute("title", accounts["demo"])
    expect(other.locator("#balance-a")).to_have_text(str(before + 150))
    other.locator("[data-account=user]").click()
    other.evaluate("localStorage.clear()")
    other.locator("#check-key").click()
    expect(other.locator("#key-result")).to_contain_text("missing")
    assert other.evaluate("localStorage.length") == 0
    other.close()
    assert len(sends) == 4
    page.evaluate("window.walletEvents.accountsChanged([])")
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    expect(page.locator("#faucet")).to_be_disabled()
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    page.locator("#wallet").click()
    expect(page.locator("#submit-swap")).to_have_text("Connect wallet")
    expect(page.locator("#identity")).to_be_hidden()
    expect(page.locator("#account-id")).to_be_empty()
    print("PASS  Four Anvil approvals, pending receipt recovery, separate profile keys and a shared L1 contract")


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
    page.locator(".pitch .light").click()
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
            page = browser.new_page(viewport={"width": width, "height": height})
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
            print(f"PASS  {width}px · overview, both routes, Chiado replay, search, live quote and export", flush=True)
            page.close()
        browser.close()


if __name__ == "__main__":
    main()
