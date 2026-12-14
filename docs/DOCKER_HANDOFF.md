# MinEEZ on Chiado

Start with the **keyless stack**. It serves the architecture walkthrough,
live quotes and a read-only view of Chiado rollup 5. Only enable signing on a
host authorized to hold the registered test attester. **Never request or mount the
deployment key, a browser wallet seed, the repository SSH key or a project `.env`.**

Use **one website at `https://mineez.gcd.ovh`**. The browser runs the Rust L2
state machine and batch builder in WebAssembly. Reloading replays the same public
rollup from Chiado events. The `rpc` service filters **L1** reads for the API.
Leave it private. There is no need to run an L2 RPC at `rpc.mineez.gcd.ovh` or
enable the native follower for this dApp. New posts require the signing overlay
and a browser wallet with test xDAI.

## Start from a reviewed checkout

Use a patched, dedicated Linux host and a local Docker daemon. Tested with Engine
29.1.3 and Compose 2.40.3. Use Engine 28+ for the
[localhost publishing fix](https://docs.docker.com/engine/network/port-publishing/)
and Compose 2.24.4+ for the test override. Use a fresh clone, review the commit
and base-image digests, and keep unrelated users out of the Docker group. A
daemon administrator can read the key and container memory.

The web build uses BuildKit to download Solidity 0.8.34 from
`binaries.soliditylang.org` and check its SHA-256 digest. The browser loads
the compiler from the website on first use. Visitors need access to
`sourcify.dev` for public source verification. The signer stays offline.

```bash
git clone https://github.com/filoozom/mini-eez.git
cd mini-eez
git log -1 --oneline
docker version
docker compose version
mini_compose() {
  docker compose --env-file /dev/null -f docker-compose.yaml "$@"
}
mini_compose config --quiet
mini_compose up --build --wait
mini_compose ps
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/state
```

Use a clean shell. `--env-file /dev/null` skips automatic loading of a project
`.env`. Explicit `-f` avoids merging a local override. Shell variables still take
precedence. If port 8080 is busy, export `MINI_PORT=18080` before starting and use
that port throughout. Open [the website](http://127.0.0.1:8080/) using the exact
origin. `/api/state` should include `"readOnly":true`. The health checks exercise
local services. The state request also tests Chiado connectivity and registration.
Choose **Swap on Chiado**. Check for a live quote with posting disabled.

## What runs

```mermaid
flowchart LR
    Browser["Browser · Rust/WASM"] -->|loopback or HTTPS proxy| Web["nginx"]
    Web -->|internal| API["Snapshot API"]
    API -->|internal| RPC["Read-only RPC relay"]
    RPC -->|HTTPS| Chain["rpc.chiadochain.net"]
    API -.->|Unix socket only| Signer["Optional offline signer"]
    Key["Read-only secret file"] --> Signer
    Wallet["Browser wallet"] -->|user approval and gas| Gateway["Gateway, payment router or Solidity factory on Chiado"]
    Browser -->|simulate and request approval| Wallet
    Browser -.->|public source after deployment| Sourcify["Sourcify"]
```

| Service | UID and GID | Access |
| --- | --- | --- |
| `web` | `101:101` | Only published website port, bound to `127.0.0.1`. Static files and three API routes. A 16 MiB private tmpfs holds nginx scratch files. |
| `api` | `10002:10001` | Two internal networks. No published port or internet route. Only the signing overlay mounts the socket directory, read-only. |
| `rpc` | `10003:10003` | No published port. Filters JSON-RPC reads and uses a fixed HTTPS endpoint. Rejects redirects. This service needs outbound DNS and HTTPS. |
| `signer` | `1000:10001` by default | No network adapter beyond loopback. Only this process gets the key. Its writable 512 KiB tmpfs holds the Unix socket. |
| `node` | `65534:65534` | Optional native follower, loopback port 8547. No posting, proving or builder credentials. |

All services run as non-root users with **all Linux capabilities dropped**,
`no-new-privileges`, a read-only root filesystem, private PID namespaces, disabled
IPC, zero core size, resource limits and bounded local logs. Keep the default
seccomp filter and the host's AppArmor or SELinux policy active. Never grant
`privileged`, add capabilities, enable host namespaces, mount the Docker socket
or bind the checkout into a service. The build contexts use allowlists. Prebuilt
WASM lets the website start without Rust, Foundry or a second repository.
The web image fetches Solc 0.8.34 from `binaries.soliditylang.org` during its build
and checks a pinned SHA-256. It serves the compiler locally. The containers need
no additional runtime egress. The browser submits the public Solidity source
directly to `https://sourcify.dev` after deployment. Preserve the nginx CSP
for same-origin workers, WebAssembly and this verification endpoint.

## Enable signing only on an authorized host

1. Confirm the [manifest](../contracts/deployments/chiado.json) and the on-chain
   proof system for chain **10200**, rollup **5**. The expected attester is
   `0x302F3D1B26961BB436B1f4247cc7258bE1460ac3`. A newly generated key cannot
   sign for this registration. If the matching secret is unavailable, stay keyless.
2. Have the operator provision that one test key from a secret manager into a
   protected runtime directory outside Git and all build contexts. Use a regular
   file of 64 hex digits, optional `0x` prefix, mode `0400` or `0600` and a dedicated
   nonzero owner UID. Use a private parent directory, preferably on tmpfs. Never
   paste the contents into a command, environment variable, support request or log.
3. Check how the host maps UIDs. [Compose file secrets](https://docs.docker.com/reference/compose-file/container-spec/#secrets)
   use a bind mount. The in-container owner must match the signer UID. Prefer
   [rootless Docker](https://docs.docker.com/engine/security/rootless/) or user
   namespace remapping where compatible. Translate the host UID if remapped and
   test the tmpfs driver first. If ownership, mount or resource controls fail,
   keep signing disabled. Do not loosen permissions or run the signer as root.

These example paths assume the operator provisioned the key for container UID
1000. Change the path and UID to match that host. Only the **path** goes in the shell.

```bash
export MINI_ATTESTER_FILE=/run/mini-eez-secrets/attester.key
export MINI_SIGNER_UID=1000
stat -c '%F mode=%a uid=%u' "$MINI_ATTESTER_FILE"
mini_signed() {
  docker compose --env-file /dev/null -f docker-compose.yaml -f docker-compose.signer.yaml "$@"
}
mini_signed config --quiet
mini_signed up --build --wait
mini_signed ps
curl -fsS http://127.0.0.1:8080/api/attester
```

Check the returned address, chain and rollup before enabling user traffic. A
wrong key or overly permissive file must prevent signer startup. The API reads
one block-pinned snapshot. The signer trusts that snapshot for L1 freshness,
checks the witness, fixed deployment, allowed operations, account authority
and root transition in Rust, then returns an ECDSA signature. It never accepts a
digest for blind signing. Treat the API, RPC data and signer as trusted components.
The browser verifies the result. The wallet simulates and posts a single transaction
and pays test gas. The destination is the configured gateway, wallet payment
router or Solidity factory, depending on the action. No funded
server account is required. This is a trusted testnet demo with no production proof.

## Serve mineez.gcd.ovh

Point the domain at the HTTPS host. Keep Docker on loopback. On the host, set the
exact public origin without a trailing slash and recreate the stack. Keep this
variable set for subsequent Compose updates. Choose the command for the active mode.

```bash
export MINI_PUBLIC_ORIGIN=https://mineez.gcd.ovh
mini_compose up --build --wait              # keyless
# Or, with the registered test attester configured above
# mini_signed up --build --wait
curl -fsS -H 'Host: mineez.gcd.ovh' http://127.0.0.1:8080/api/state
```

Forward the whole site, including `/api/*`, to the same loopback listener. Keep
the original Host and Origin. With [Caddy running on the host](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy),
add this site block to the existing Caddyfile and validate it before reloading.

```caddyfile
mineez.gcd.ovh {
    reverse_proxy 127.0.0.1:8080
}
```

```bash
curl -fsS https://mineez.gcd.ovh/healthz
curl -fsS https://mineez.gcd.ovh/api/state
# With signing enabled
curl -fsS https://mineez.gcd.ovh/api/attester
```

Check `readOnly`, then open [Swap](https://mineez.gcd.ovh/#swap), [Transfer](https://mineez.gcd.ovh/#transfer),
[Builder](https://mineez.gcd.ovh/#builder), [Multicall](https://mineez.gcd.ovh/#multicall) and
[Activity](https://mineez.gcd.ovh/#activity). The ML-DSA key lives in local site
storage. The same wallet on localhost and on the public domain will see different
L2 accounts. Clearing storage loses access. The L1 contract tab follows the
Ethereum address across browsers.

## Update an existing signed installation

Use the same Compose project, public origin and attester file as the running stack.
The [signing setup](#enable-signing-only-on-an-authorized-host) defines `mini_signed`.
From a clean checkout of `main`, review the incoming changes and rebuild the website,
API and signer together. A restart by itself reuses the old images. Rollup 5
also accepts transactions from the [Solidity factory](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272).
Older builds miss its events and can stop with a root mismatch when a function
changes L2 state. Update any native followers to the same code and manifest.

```bash
git pull --ff-only
export MINI_PUBLIC_ORIGIN=https://mineez.gcd.ovh
mini_signed up --build --wait
mini_signed ps
curl -fsS https://mineez.gcd.ovh/api/attester
curl -fsS https://mineez.gcd.ovh/api/state | grep -F 0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e >/dev/null
curl -fsS https://mineez.gcd.ovh/builder.mjs | grep compileFunction
curl -fsS https://mineez.gcd.ovh/deployment.mjs | grep 0xe3b259f44f2607997c51AA082114BC2bA27aB272
curl -fsS https://mineez.gcd.ovh/api/state | grep -F 0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c >/dev/null
curl -fsS https://mineez.gcd.ovh/transfer.mjs | grep setupTransfer
curl -fsS https://mineez.gcd.ovh/deployment.mjs | grep 0x0C6F939F793fCA9996D7274f1899Fc61A915043d
```

For a keyless installation use `mini_compose` instead and skip the attester check.
Reload the dApp without clearing site storage. Connect the same wallet, compare the
full **L2 account** address and choose **Check key**. A keyless host supports these
checks. [Sending tokens](../web/README.md#send-test-tokens-between-browsers) requires
the signing overlay. The contracts are already deployed. Keep the existing signer,
rollup, browser storage and same-origin API. No public L2 RPC is required.
See [wallet proxies and multicalls](../web/README.md#wallet-proxies-and-multicalls).

Before spending any gas, open [Builder](https://mineez.gcd.ovh/#builder).
Choose **Split 2 A** and **Check code**. Then choose **See Check funds on Chiado**
for the [verified two-account read](BUILDER.md#reproduce-the-public-run).
In [Multicall](https://mineez.gcd.ovh/#multicall) choose **Inspect all eight calls**.
The example in block 24,457,533 should show
both recipients reaching 0.5 A and eight applied entries. A separate read-only
check, `node web/check-payments.mjs`, uses the public archive RPC from your
checkout. It needs no key or change to the Docker egress rules. The site retries
short RPC rate limits twice for reads. For longer interruptions, refresh later.

## Before exposing the site

- Compose has no ChatGPT dependency or visitor login. The Caddy example makes the
  selected mode public. With signing enabled, anyone can request attestations
  for valid test actions. Same-origin checks do not authenticate a user. For a
  restricted demo, apply access controls to the whole origin at the edge.
  For public use, keep the 68 KiB request limit and rate-limit each client at the
  edge. nginx may see one proxy IP for all visitors. Avoid logging request bodies
  or sensitive headers.
- Restrict host ingress to the intended TLS endpoint and administration path.
  Filter Docker-forwarded traffic too. Restrict egress to the relay's required
  DNS and `rpc.chiadochain.net:443` via host/network policy. The ingress bridge
  disables masquerading and inter-container traffic. This alone cannot enforce
  a destination allowlist. Deny access to host services and cloud metadata.
- Patch the host and Docker. Check cgroup enforcement, core dump handling and swap
  policy on the host. Review updated image digests before rebuilding. Treat
  browser code changes as security-sensitive because the L2 test key lives in
  origin storage. Use test assets only.

## Verify and stop

Run the integration check from the checkout with Python 3 and a local Linux
Docker daemon. It creates a separate project, replaces the RPC with a fixture,
uses a disposable signing key, publishes no ports and cleans up its own resources.

```bash
python3 tools/test_compose.py
mini_compose exec -T api grep -E '^(Uid|Cap|NoNewPrivs|Seccomp)' /proc/1/status
# With signing enabled
mini_signed exec -T signer grep -E '^(Uid|Cap|NoNewPrivs|Seccomp)' /proc/1/status
docker inspect --format '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}}' "$(mini_signed ps -q signer)"
```

Expect a nonzero UID, all-zero capability masks, `NoNewPrivs: 1` and `Seccomp: 2`.
For the signer expect `none true [ALL]`. If a check fails, keep traffic closed.
For the optional native follower in keyless mode, use `mini_compose --profile node up --build --wait`
then `mini_compose --profile node exec -T node mini-node root`. Use `mini_signed`
for both commands if signing is enabled. Keep port 8547 private.

To disable signing, stop the signed stack **with the same files** before returning
to keyless mode. Omitting the overlay alone can leave the signer running.

```bash
mini_signed --profile node down --volumes
unset MINI_ATTESTER_FILE MINI_SIGNER_UID
mini_compose up --wait
# To stop the keyless stack, including the optional follower
mini_compose --profile node down
```

The only named volume in this configuration is the temporary socket directory.
The host secret survives shutdown. Withdraw it through the provisioning system.
For suspected key exposure, stop signing immediately and notify the operator.
Replacing the file alone cannot revoke an on-chain signer. Resume only after the
proof system, registration and client manifest agree on a safe replacement.
