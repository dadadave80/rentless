"""Register or resume an ENSv2 Sepolia parent, create its feed child, and publish consent."""
import json
import os
import re
import secrets
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]


def run(args, env=None):
    result = subprocess.run(args, cwd=ROOT, env=env, text=True, capture_output=True)
    if result.returncode:
        # Calldata for an unrevealed commitment is sensitive.
        message = (result.stderr or result.stdout).strip()
        message = re.sub(r"0x[0-9a-fA-F]{64,}", "[data]", message)
        raise RuntimeError(args[0] + ": " + message[:700])
    return result.stdout.strip()


def main():
    rpc = os.environ["SEPOLIA_RPC_URL"]
    chain = run(["cast", "chain-id", "--rpc-url", rpc])
    if chain != "11155111":
        raise ValueError("Expected Sepolia")
    agent_name = os.environ["ENS_AGENT_NAME"]
    parent = os.environ["ENS_PARENT_NAME"]
    if not re.fullmatch(r"[a-z0-9-]+\.[a-z0-9-]+\.eth", agent_name) or agent_name.split(".", 1)[1] != parent:
        raise ValueError("Expected an agent subname under the configured parent")

    cli = os.environ.get("ENS_CLI", "ens")
    cli_command = ["bun", cli] if cli.endswith((".js", ".mjs", ".ts")) else [cli]
    clean = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR") if key in os.environ}
    def ens(*args):
        return json.loads(run([*cli_command, *args, "--chain", "sepolia", "--rpc", rpc, "--format", "json"], clean))

    registered = not ens("available", parent)["available"]
    registrar = json.loads((ROOT / "generated/ens-sepolia.json").read_text())["ETHRegistrar"]
    price = None
    if registered:
        print(f"{parent}: registered", flush=True)
    else:
        price = ens("price", parent)
        if price["version"] != "v2" or price["registrar"].lower() != registrar.lower():
            raise ValueError("Unexpected registrar")
        print(f"{parent}: available, testnet registration quote={price['totalFormatted']} {price['tokenSymbol']}", flush=True)
    if sys.argv[1:] != ["--apply"]:
        return
    # Consent is generated before the first spend so missing keys or URLs fail early.
    calldata = run(["bun", "identity/records.ts"])
    if not re.fullmatch("0x[0-9a-fA-F]+", calldata):
        raise ValueError("Invalid resolver batch")
    alias = os.environ.get("SEPOLIA_KEYSTORE")
    if alias:
        owner = run(["cast","wallet","address","--account",alias])
        signer = ["--account",alias]
        if run(["cast","code",owner,"--rpc-url",rpc]) != "0x":
            raise ValueError("Use a dedicated EOA capable of receiving the ENS ownership token")
    else:
        if urlparse(rpc).hostname not in ("127.0.0.1", "localhost") or "anvil" not in run(["cast","client","--rpc-url",rpc]).lower():
            raise ValueError("Set SEPOLIA_KEYSTORE for public writes")
        accounts = json.loads(run(["cast","rpc","eth_accounts","--rpc-url",rpc]))
        owner = next((addr for addr in accounts if run(["cast","code",addr,"--rpc-url",rpc]) == "0x"), None)
        if not owner:
            raise ValueError("Start Anvil with --mnemonic-random so the fork has a fresh EOA")
        signer = ["--unlocked","--from",owner]
    state = ROOT / ".rentless" / (parent + "-" + owner.lower() + ("-fork" if not alias else ""))
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    def send(to, *args):
        receipt = json.loads(run(["cast","send",to,*args,"--rpc-url",rpc,"--chain","11155111",*signer,"--json"]))
        if receipt["status"] != "0x1":
            raise ValueError("Transaction reverted")
        tx = receipt["transactionHash"]
        print(tx, flush=True)
        with (state/"receipts.txt").open("a") as file:
            file.write(tx+"\n")
    def apply(tx):
        if int(tx.get("value", "0")) != 0:
            raise ValueError("Unexpected native payment")
        send(tx["to"], tx["data"])
    def call(to, sig, *args):
        return run(["cast","call",to,sig,*args,"--rpc-url",rpc]).split()[0]

    resolver = ens("resolver","deploy",owner)
    if registered and ens("whois", parent).get("owner","").lower() != owner.lower():
        raise ValueError("This parent has another owner")
    if not resolver["alreadyDeployed"]:
        apply(resolver)
    address = resolver["resolver"]
    if not registered:
        path = state / "commit-secret"
        if not path.exists():
            with path.open("x") as file:
                path.chmod(0o600)
                file.write("0x"+secrets.token_hex(32))
        args = [parent,"--owner",owner,"--secret",path.read_text(),"--resolver",address]
        commit = ens("register","commit",*args)
        created = int(call(registrar,"commitmentAt(bytes32)(uint64)",commit["commitment"]))
        latest = int(json.loads(run(["cast","block","latest","--json","--rpc-url",rpc]))["timestamp"],16)
        max_age = int(call(registrar,"MAX_COMMITMENT_AGE()(uint64)"))
        if not created or latest >= created + max_age:
            apply(commit)
            created = int(call(registrar,"commitmentAt(bytes32)(uint64)",commit["commitment"]))
        required_age = int(call(registrar,"MIN_COMMITMENT_AGE()(uint64)"))
        token, total = price["paymentToken"], int(price["total"])
        bal = int(call(token,"balanceOf(address)(uint256)",owner))
        if bal < total:
            if price.get("testTokenMint",{}).get("token","").lower() != token.lower():
                raise ValueError("Fund the Sepolia registration token")
            send(token,"mint(address,uint256)",owner,str(total-bal))
        if int(call(token,"allowance(address,address)(uint256)",owner,registrar)) < total:
            send(token,"approve(address,uint256)",registrar,str(total))
        if not alias:
            run(["cast","rpc","evm_increaseTime",str(required_age+1),"--rpc-url",rpc])
            run(["cast","rpc","evm_mine","--rpc-url",rpc])
        else:
            time.sleep(max(0, created+required_age+2-int(time.time())))
        apply(ens("register","reveal",*args))
    sub = ens("subregistry","deploy",parent,"--deployer",owner)
    if not sub["alreadySet"]:
        if not sub["alreadyDeployed"]:
            apply(sub)
        apply(ens("subregistry","set",parent,"--registry",sub["subregistry"]))
    child = ens("whois",agent_name)
    if child.get("status") != "REGISTERED":
        apply(ens("subname","create",agent_name,"--owner",owner,"--resolver",address))
    elif child.get("owner","").lower() != owner.lower() or child.get("resolver","").lower() != address.lower():
        raise ValueError("Unexpected child ownership or resolver")
    send(address, calldata)
    print(ens("get","text",agent_name,"--key","agent-context"))


if __name__ == "__main__":
    main()
