#!/usr/bin/env python3
"""Exercise both Compose modes with a dummy key, an internal network and a fake RPC."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tools/fixtures"


def prepare(work):
    """Build from an allowlist. Never copy .env, operator files, or a deploy key."""
    for path in ["docker-compose.yaml", "docker-compose.signer.yaml",
                 "web/.dockerignore", "web/Dockerfile", "web/nginx.conf", "web/worker/Dockerfile",
                 "web/worker/api.mjs", "web/worker/chiado.mjs", "web/worker/health.mjs",
                 "web/worker/socket.mjs", "web/worker/signer.mjs", "web/worker/attester.wasm"]:
        (work / path).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / path, work / path)
    dist = work / "web/dist"
    dist.mkdir()
    for path in ["runtime.mjs", "index.html", "mini.wasm", "app.mjs", "transfer.mjs"]:
        shutil.copyfile(ROOT / "web/dist" / path, dist / path)
    d = json.loads((ROOT / "contracts/deployments/chiado.json").read_text())
    # Public disposable scalar 1. Its public address only exists in the test copy.
    d["proofSigner"] = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
    (dist / "deployment.mjs").write_text("export default " + json.dumps(d))
    shutil.copyfile(FIXTURES / "chiado-rpc.mjs", work / "web/worker/rpc.mjs")
    file = work / "web/worker/Dockerfile"
    file.write_text(file.read_text().replace("FROM base AS rpc",
                    "FROM base AS rpc\nCOPY dist/deployment.mjs ./dist/"))
    (work / "test.yaml").write_text("""services:
  web:
    ports: !reset []
networks:
  ingress:
    internal: true
  outbound:
    internal: true
""")


def test(work):
    prepare(work)
    key = work / "dummy.key"
    uid = os.getuid() or 1000
    key.write_text(f"{1:064x}\n")
    key.chmod(0o400)
    if not os.getuid():
        os.chown(key, uid, -1)
    env = {k: os.environ[k] for k in ("PATH", "HOME", "DOCKER_HOST", "XDG_RUNTIME_DIR") if k in os.environ}
    env.update(MINI_ATTESTER_FILE=str(key), MINI_SIGNER_UID=str(uid))
    # tempfile may leave an underscore next to a hyphen, invalid in an image name.
    project = work.name.replace("_", "-")
    base = ["docker", "compose", "--env-file", "/dev/null", "-p", project, "-f", "docker-compose.yaml"]
    overlay = ["-f", "docker-compose.signer.yaml"]

    def compose(*args, signed=True, stdin=None, expect_failure=None):
        cmd = base + (overlay if signed else []) + ["-f", "test.yaml", *args]
        result = subprocess.run(cmd, cwd=work, env=env, input=stdin, text=True, capture_output=True, timeout=180)
        if expect_failure:
            assert result.returncode, "signer accepted an invalid test key"
            assert expect_failure in result.stderr, "unexpected cause for signer startup failure"
        elif result.returncode:
            raise RuntimeError(result.stderr[-1600:])
        return result.stdout.strip()

    def inspect(name, signed):
        cid = compose("ps", "-q", name, signed=signed)
        spec = json.loads(subprocess.check_output(["docker", "inspect", cid], env=env, timeout=10))[0]
        host, config = spec["HostConfig"], spec["Config"]
        assert int(config["User"].split(":")[0]) > 0
        assert not host["Privileged"] and host["ReadonlyRootfs"] and not host["CapAdd"]
        assert host["CapDrop"] == ["ALL"] and "no-new-privileges:true" in host["SecurityOpt"]
        assert host["IpcMode"] == "none" and not host["PortBindings"]
        assert host["Memory"] == host["MemorySwap"] > 0 and host["NanoCpus"] > 0
        assert 0 < host["PidsLimit"] <= 64
        assert any(l["Name"] == "core" and l["Hard"] == 0 for l in host["Ulimits"])
        status = compose("exec", "-T", name, "cat", "/proc/1/status", signed=signed)
        fields = dict(line.split(":", 1) for line in status.splitlines() if ":" in line)
        assert int(fields["NoNewPrivs"]) == 1 and int(fields["Seccomp"]) == 2
        assert all(int(fields[k], 16) == 0 for k in ("CapEff", "CapPrm", "CapBnd", "CapAmb", "CapInh"))
        mounts = {m["Destination"]: m for m in spec["Mounts"]}
        if name == "signer":
            assert host["NetworkMode"] == "none"
            assert not mounts["/run/secrets/mini_attester"]["RW"] and mounts["/run/mini"]["RW"]
        else:
            assert "/run/secrets/mini_attester" not in mounts
            if signed and name == "api":
                assert not mounts["/run/mini"]["RW"]
            else:
                assert "/run/mini" not in mounts

    client = (work / "web/dist/runtime.mjs").read_text() + "\n" + (FIXTURES / "compose-client.mjs").read_text()
    try:
        for signed in (False, True):
            # Exercise the production Host and Origin through nginx without any DNS or TLS traffic.
            if signed:
                env["MINI_PUBLIC_ORIGIN"] = "https://mineez.gcd.ovh"
            services = ["web", "api", "rpc"] + (["signer"] if signed else [])
            compose("build", "--quiet", *services, signed=signed)
            if signed:
                key.chmod(0o644)
                compose("run", "--rm", "--no-deps", "signer", expect_failure="0400 or 0600")
                key.chmod(0o600)
                key.write_text(f"{2:064x}\n")
                compose("run", "--rm", "--no-deps", "signer", expect_failure="does not match the rollup attester")
                key.write_text(f"{1:064x}\n")
                key.chmod(0o400)
                print("PASS  Signer refuses weak file permissions and an unregistered key", flush=True)
            compose("up", "--wait", "--wait-timeout", "55", "--no-build", signed=signed)
            for name in services:
                inspect(name, signed)
            print("PASS  Effective process restrictions and mounts for", ", ".join(services), flush=True)
            print(compose("exec", "-T", "api", "node", "--input-type=module", signed=signed, stdin=client),
                  flush=True)
    finally:
        compose("down", "--volumes", "--rmi", "local", "--remove-orphans")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run Python without -O so assertions are active.")
    with tempfile.TemporaryDirectory(prefix="mini-test-") as directory:
        test(Path(directory))
