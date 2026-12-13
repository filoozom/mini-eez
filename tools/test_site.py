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


def wallet_test(page, base):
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

    page.expose_function("anvilOnly", provider)
    page.add_init_script("""window.walletEvents = {}
        window.ethereum = {request:req=>window.anvilOnly(req),
          on:(name,fn)=>window.walletEvents[name]=fn}""")
    page.goto(base)
    page.locator("#network").click()
    page.locator("[data-network=chiado]").click()
    expect(page.locator("#network-name")).to_have_text("Local Anvil")
    expect(page.locator("#submit-swap")).to_have_text("Connect wallet")
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    for origin in ("user", "demo"):
        page.locator(f"[data-account={origin}]").click()
        page.locator("#faucet").click()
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
            expect(page.locator("#faucet")).to_be_disabled()
            page.locator("#check-pending").click()
        expect(page.locator("#progress")).to_contain_text("Deposit settled")
        expect(page.locator("#check-pending")).to_be_hidden()
        assert not page.evaluate("Object.keys(sessionStorage).some(k=>k.startsWith('eez-mini:pending:'))")
        page.locator("#amount").fill("100")
        page.locator("#submit-swap").click()
        expect(page.locator("#progress")).to_contain_text("Swap settled")
        expect(page.locator("#backing")).to_have_text("Matched")
        expect(page.locator("#trace-status")).to_have_text("Settled")
    assert len(sends) == 4 and len(set(sends)) == 3
    page.locator("#last-result a").click()
    expect(page.locator(".batch[open] h3")).to_have_count(4)
    assert "#chiado/activity/" in page.url
    page.reload()
    expect(page.locator("#network-name")).to_have_text("Local Anvil")
    expect(page.locator(".batch[open] h3")).to_have_count(4)
    page.locator("#open-app").click()
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    expect(page.locator("#balance-a")).to_have_text("150")
    assert len(sends) == 4
    page.evaluate("window.walletEvents.accountsChanged([])")
    expect(page.locator("#wallet")).to_have_text("Connect wallet")
    expect(page.locator("#faucet")).to_be_disabled()
    page.locator("#wallet").click()
    expect(page.locator("#faucet")).to_be_enabled()
    page.locator("#wallet").click()
    expect(page.locator("#submit-swap")).to_have_text("Connect wallet")
    page.locator("#network").click()
    page.locator("[data-network=browser]").click()
    expect(page.locator("#balance-a")).to_have_text("500", timeout=20000)
    print("Four Anvil approvals. A reload restored the pending receipt without a duplicate post.")


def exercise(page, base, capture):
    def snap(name):
        page.evaluate("document.fonts.ready")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
        if capture:
            page.screenshot(path=str(capture / f"eez-{name}-{page.viewport_size['width']}.png"), full_page=True)

    assert page.goto(base).ok
    expect(page.locator("#step-title")).to_have_text("Release A from the vault")
    snap("overview")
    page.locator(".pitch .light").click()
    page.locator("[data-route=demo]").click()
    expect(page.locator(".step")).to_have_count(4)
    for _ in range(3):
        page.locator("#step-advance").click()
    expect(page.locator("#step-title")).to_have_text("Read the new balance")
    page.locator("#open-example").click()
    expect(page.locator(".batch[open] h3")).to_have_count(4)
    page.locator("#search").fill("0x78c575eded460c07284")
    expect(page.locator(".batch")).to_have_count(1)
    page.locator(".batch > summary").click()
    expect(page.locator(".batch-body .note")).to_have_count(4)
    page.locator(".batch-body details").first.locator("summary").click()
    snap("partial")
    page.locator("#open-app").click()
    expect(page.locator("#balance-a")).to_have_text("500", timeout=20000)
    expect(page.locator("#quote")).to_have_attribute("title", "99.600698103990321649")
    snap("swap")
    for value in ("100", "1000", "1000000", "0.00000000001"):
        page.locator("#amount").fill(value)
        assert page.locator("#quote").evaluate("""el => {
            const text = document.createRange()
            text.selectNodeContents(el)
            return text.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth + 1
        }"""), (value, page.viewport_size)
    for value in ("0", "1.0000000000000000001", "1e2", "-2", "501", "0.000000000000000001"):
        page.locator("#amount").fill(value)
        expect(page.locator("#submit-swap")).to_be_disabled()
    page.locator(".max").click()
    expect(page.locator("#amount")).to_have_value("500")
    page.locator("#amount").fill("100")
    page.locator("#submit-swap").click()
    expect(page.locator("#balance-b")).to_have_attribute("title", "99.600698103990321649")
    expect(page.locator(".timeline .done")).to_have_count(5)
    page.locator("[data-account=demo]").click()
    page.locator("#submit-swap").click()
    expect(page.locator("#balance-b")).to_have_attribute("title", "99.402191926712676434")
    expect(page.locator(".timeline .done")).to_have_count(4)
    page.locator("[data-account=user]").click()
    page.locator("#stale").check()
    page.locator("#submit-swap").click()
    expect(page.locator("#last-result")).to_contain_text("settled on retry")
    snap("receipt")
    page.locator("#faucet").click()
    page.locator("#fund-amount").fill("1.25")
    page.locator("#fund-form button").click()
    expect(page.locator("#balance-a")).to_have_text("301.25")
    page.locator("#last-result a").click()
    expect(page.locator(".batch")).to_have_count(6)
    with page.expect_download() as downloaded:
        page.locator("#download").click()
    output = json.loads(downloaded.value.path().read_text())
    assert len(output["batches"]) == 6 and all(item["equal"] for item in output["inventory"])
    assert "seed" not in json.dumps(output)
    page.locator("#open-app").click()
    page.locator("#reset-session").click()
    page.locator("#reset-confirm").click()
    expect(page.locator("#balance-a")).to_have_text("500")
    expect(page.locator("#batch-count")).to_have_text("2")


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
                wallet_test(page, base)
            if args.read_only:
                page.goto(base + "#chiado")
                expect(page.locator("#submit-swap")).to_have_text("Chiado is read-only", timeout=46000)
                expect(page.locator("#submit-swap")).to_be_disabled()
                expect(page.locator("#wallet")).to_be_hidden()
                expect(page.locator("#refresh")).to_be_enabled()
                expect(page.locator("#faucet")).to_be_disabled()
                expect(page.locator("#state-root")).to_be_enabled()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if args.capture:
                    page.screenshot(path=str(args.capture / f"eez-read-only-{width}.png"), full_page=True)
                page.locator("#network").click()
                page.locator("[data-network=browser]").click()
                expect(page.locator("#submit-swap")).to_be_enabled()
                expect(page.locator("#balance-a")).to_have_text("500")
            assert not errors, errors
            print(f"PASS  {width}px · overview, recorded run, both routes, retry, deposit, export, reset", flush=True)
            page.close()
        browser.close()


if __name__ == "__main__":
    main()
