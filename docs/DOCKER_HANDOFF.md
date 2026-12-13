# Docker Compose handoff for the next operator

Start with the **keyless stack**. It serves the architecture walkthrough, both
practice swaps and a read-only view of Chiado rollup 5. Only enable signing on a
host authorized to hold the registered test attester. **Never request or mount the
deployment key, a browser wallet seed, the repository SSH key or a project `.env`.**

## Start from a reviewed checkout

Use a patched, dedicated Linux host and a local Docker daemon. Tested with Engine
29.1.3 and Compose 2.40.3. Use Engine 28+ for the
[localhost publishing fix](https://docs.docker.com/engine/network/port-publishing/)
and Compose 2.24.4+ for the test override. Use a fresh clone, review the commit
and base-image digests, and keep unrelated users out of the Docker group. A
daemon administrator can read the key and container memory.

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
Try a swap on **Browser**. **Chiado** should show live data with posting disabled.

## What runs

```mermaid
flowchart LR
    Browser["Browser · Rust/WASM"] -->|loopback or HTTPS proxy| Web["nginx"]
    Web -->|internal| API["Snapshot API"]
    API -->|internal| RPC["Read-only RPC relay"]
    RPC -->|HTTPS| Chain["rpc.chiadochain.net"]
    API -.->|Unix socket only| Signer["Optional offline signer"]
    Key["Read-only secret file"] --> Signer
    Wallet["Browser wallet"] -->|user approval and gas| Gateway["MiniGateway on Chiado"]
    Browser -->|simulate and request approval| Wallet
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
to `0xe4F988e289770407BbE39e303F48C6709F6bEA6e` and pays the test gas. No funded
server account is required. This is a trusted testnet demo with no production proof.

## Before exposing the site

- Keep all Docker port mappings on loopback. For a public walkthrough, serve
  the keyless stack behind a patched HTTPS reverse proxy. Set
  `MINI_PUBLIC_ORIGIN=https://your-domain.example` with no trailing slash, then
  recreate the API. Forward the original Host and Origin unchanged. Use HTTPS
  for browser storage and wallet access. Changing origins changes the L2 account.
- Compose has no ChatGPT dependency and no built-in visitor login. For a signer-enabled
  host, require authentication at the reverse proxy or use a private VPN. Protect
  the whole origin, including `/api/attest`. Same-origin checks and the app header
  reduce browser cross-site requests. Any HTTP client can supply those headers.
  Keep the 68 KiB request limit and set per-user rate limits at the edge. nginx
  may see one proxy IP for all visitors. Never log request bodies or sensitive headers.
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
