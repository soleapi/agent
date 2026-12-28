#!/usr/bin/env python3
"""Report dependency specs the fork changed that the merged work tree no longer has.

    python3 -I .claude/skills/dsh-upstream-merge/scripts/audit_dependency_bumps.py <base-rev> [--fix]

<base-rev> is the merge base (the upstream tag the fork last merged). For each
package.json, a spec the fork changed relative to <base-rev> (HEAD differs from
base) but which differs in the work tree is printed. With --fix the higher of
the fork and merged specs is written back.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys

SECTIONS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")


def show(rev: str, path: str) -> dict | None:
    r = subprocess.run(["git", "show", f"{rev}:{path}"], capture_output=True, text=True)
    return json.loads(r.stdout) if r.returncode == 0 else None


def vkey(spec: str) -> tuple:
    """Semver order of the first version in a spec; a prerelease sorts before its release (7.1.0-beta < 7.1.0)."""
    m = re.search(r"(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?", spec)
    if m is None:
        return ((-1,), False, ())
    pre = m.group(2)
    return (tuple(int(n) for n in m.group(1).split(".")), pre is None, tuple(int(n) for n in re.findall(r"\d+", pre or "")))


def main() -> None:
    base = sys.argv[1]
    fix = "--fix" in sys.argv
    files = subprocess.run(["git", "ls-files", "*package.json"], capture_output=True, text=True, check=True).stdout.split()
    for path in files:
        try:
            text = open(path).read()
            merged = json.loads(text)
        except (OSError, json.JSONDecodeError) as error:  # conflicted or unreadable: the conflict pass owns it
            print(f"SKIP {path}: {error}")
            continue
        b, h = show(base, path) or {}, show("HEAD", path)
        if not h:
            continue
        for sec in SECTIONS:
            for name, fork_spec in h.get(sec, {}).items():
                got = merged.get(sec, {}).get(name)
                if b.get(sec, {}).get(name) != fork_spec and got is not None and got != fork_spec:
                    best = max(fork_spec, got, key=vkey)
                    print(f"{path} {sec} {name}: fork {fork_spec} merged {got} -> {best}")
                    if fix and best != got:
                        text = text.replace(f'"{name}": "{got}"', f'"{name}": "{best}"')
        if fix:
            open(path, "w").write(text)


if __name__ == "__main__":
    main()
