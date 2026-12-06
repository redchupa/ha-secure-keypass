"""A stand-in for keepassxc-cli in tests/test_cli.py (M10).

The command line tool runs it as its keepassxc-cli. It appends one JSON line
to ``FAKE_KP_LOG``: its arguments, and the modes of the database file and
its folder. Then it follows the next step of the JSON list in
``FAKE_KP_PLAN``:

- ``race``: first save this file as the vault's next revision on Home
  Assistant (``FAKE_KP_SERVER``, ``FAKE_KP_TOKEN``, ``FAKE_KP_VAULT``), as
  another device would while keepassxc-cli runs;
- ``race_add``: the same, but the file is the database with this entry added
  by the real keepassxc-cli;
- ``write``: replace the database file (positional ``target``, default 0)
  with this file;
- ``exit``: the exit code (default 0).

With ``FAKE_KP_REAL`` set, the command then runs on the real keepassxc-cli,
which reads the test vault's password from standard input.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

# The synthetic fixture vaults' password (scripts/make-fixtures.mjs).
PASSWORD = "fixture-password"  # noqa: S105 - synthetic test vaults
# Options whose value is the next argument.
VALUE_OPTIONS = frozenset(
    {
        "-k",
        "--key-file",
        "-y",
        "--yubikey",
        "-t",
        "--decryption-time",
        "--key-file-from",
        "--yubikey-from",
        "--set-key-file",
    }
)


def positionals(args: list[str]) -> list[str]:
    """The arguments that are not options or option values."""
    found: list[str] = []
    skip = False
    for arg in args:
        if skip:
            skip = False
        elif arg in VALUE_OPTIONS:
            skip = True
        elif not arg.startswith("-"):
            found.append(arg)
    return found


def run_real(args: list[str]) -> int:
    """The real keepassxc-cli, given the password on standard input."""
    return subprocess.run(  # noqa: S603 - the test's own program and arguments
        [os.environ["FAKE_KP_REAL"], *args],
        input=f"{PASSWORD}\n" * 3,
        text=True,
        check=False,
    ).returncode


def race(data: bytes) -> None:
    """Saves ``data`` as the vault's next revision, as another device would."""
    url = (
        f"{os.environ['FAKE_KP_SERVER']}/api/ha_secure_keypass/vaults/"
        f"{os.environ['FAKE_KP_VAULT']}/blob"
    )
    auth = {"Authorization": f"Bearer {os.environ['FAKE_KP_TOKEN']}"}
    # Plain HTTP to the test server on 127.0.0.1.
    with urllib.request.urlopen(  # noqa: S310
        urllib.request.Request(url, headers=auth)  # noqa: S310
    ) as response:
        revision = response.headers["X-HASKP-Revision"]
    request = urllib.request.Request(  # noqa: S310
        url,
        data=data,
        method="PUT",
        headers={
            **auth,
            "If-Match": f'"{revision}"',
            "X-HASKP-SHA256": hashlib.sha256(data).hexdigest(),
            "X-HASKP-Client": "panel",
        },
    )
    with urllib.request.urlopen(request) as response:  # noqa: S310
        response.read()


def race_add(database: Path, entry: str) -> None:
    """Another device adds ``entry`` to the same revision and saves it first."""
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder) / "other-device.kdbx"
        shutil.copyfile(database, copy)
        if run_real(["add", str(copy), entry]) != 0:
            sys.exit("fake keepassxc-cli: the other device's add failed")
        race(copy.read_bytes())


def main() -> int:
    args = sys.argv[1:]
    names = positionals(args[1:])
    entry: dict[str, object] = {"args": args}
    if names and Path(names[0]).exists():
        database = Path(names[0])
        entry["mode"] = oct(database.stat().st_mode & 0o777)
        entry["folder_mode"] = oct(database.parent.stat().st_mode & 0o777)
    with Path(os.environ["FAKE_KP_LOG"]).open("a", encoding="utf-8") as log:
        log.write(json.dumps(entry) + "\n")

    plan_path = Path(os.environ["FAKE_KP_PLAN"])
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    step = plan.pop(0) if plan else {}
    plan_path.write_text(json.dumps(plan), encoding="utf-8")

    if "race" in step:
        race(Path(step["race"]).read_bytes())
    if "race_add" in step:
        race_add(Path(names[0]), step["race_add"])
    if "write" in step:
        target = Path(names[step.get("target", 0)])
        target.write_bytes(Path(step["write"]).read_bytes())
    if os.environ.get("FAKE_KP_REAL"):
        return run_real(args)
    return int(step.get("exit", 0))


if __name__ == "__main__":
    sys.exit(main())
