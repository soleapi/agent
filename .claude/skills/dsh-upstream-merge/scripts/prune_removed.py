#!/usr/bin/env python3
"""Delete files an upstream merge brought back into trees the fork removed.

Run from the repository root after `git merge --no-commit` (before or after the
conflict pass):

    python3 -I .claude/skills/dsh-upstream-merge/scripts/prune_removed.py [--dry-run]

It removes from the index and work tree every tracked or unmerged path that falls
under fork-policy.json `removed_trees` or `removed_package_dirs`, or whose file
name is in `removed_file_globs`, unless the path is under `kept_paths`.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

POLICY = json.loads((Path(__file__).resolve().parent / "fork-policy.json").read_text())
ROOTS = POLICY["removed_trees"] + POLICY["removed_package_dirs"]
KEPT = POLICY["kept_paths"]
NAMES = set(POLICY["removed_file_globs"])


def under(path: str, roots: list[str]) -> bool:
    return any(path == r or path.startswith(r + "/") for r in roots)


def main() -> None:
    dry = "--dry-run" in sys.argv
    out = subprocess.run(["git", "ls-files", "-z", "--cached"], capture_output=True, text=True, check=True).stdout
    paths = sorted({p for p in out.split("\0") if p})
    doomed = [p for p in paths if not under(p, KEPT) and (under(p, ROOTS) or p.rsplit("/", 1)[-1] in NAMES)]
    groups: dict[str, int] = {}
    for p in doomed:
        key = "/".join(p.split("/")[:3])
        groups[key] = groups.get(key, 0) + 1
    for key, n in sorted(groups.items(), key=lambda kv: -kv[1]):
        print(f"{n:5d}  {key}")
    print(f"{'would remove' if dry else 'removed'} {len(doomed)} file(s)")
    if doomed and not dry:
        subprocess.run(["git", "rm", "-q", "-f", "--pathspec-from-file=-"], input="\n".join(doomed), text=True, check=True)


if __name__ == "__main__":
    main()
