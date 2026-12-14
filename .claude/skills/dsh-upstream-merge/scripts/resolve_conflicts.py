#!/usr/bin/env python3
"""Resolve the mechanical conflict hunks of an upstream DSH merge.

Run from the repository root during a conflicted `git merge`:

    python3 -I .claude/skills/dsh-upstream-merge/scripts/resolve_conflicts.py [--dry-run] [paths...]

Without paths it scans every unmerged (UU/AA) file. A hunk is rewritten only when
a rule below recognizes it; every other hunk stays in place for a person to resolve.
A file whose hunks are all resolved is written back and `git add`ed.

Rules:
- package.json hunks whose lines are only "description"/"version": take upstream's
  version and upstream's description after the brand rewrite.
- package.json hunks of dependency lines: keep the union; when both sides pin the
  same name, keep the higher spec; drop names in fork-policy.json
  `removed_package_names`. Afterwards run audit_dependency_bumps.py, which also
  catches non-conflicting lines where upstream lowered a fork bump.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
POLICY = json.loads((HERE / "fork-policy.json").read_text())
BRAND = [(re.compile(p), r) for p, r in POLICY["brand_rewrites"]]
REMOVED = set(POLICY["removed_package_names"])

HUNK = re.compile(r"^<<<<<<< [^\n]*\n(.*?)^=======\n(.*?)^>>>>>>> [^\n]*\n", re.S | re.M)
KEY = re.compile(r'^\s*"([^"]+)"\s*:')


def brand(text: str) -> str:
    for pattern, repl in BRAND:
        text = pattern.sub(repl, text)
    return text


def version_key(line: str) -> tuple[int, ...]:
    """Numeric parts of a `"name": "spec"` line's spec; non-numeric specs sort lowest."""
    spec = line.split(":", 1)[1]
    return tuple(int(n) for n in re.findall(r"\d+", spec)) or (-1,)


def keys(block: str) -> list[str]:
    return [m.group(1) for line in block.splitlines() if (m := KEY.match(line))]


def resolve_package_json(ours: str, theirs: str) -> str | None:
    ok, tk = keys(ours), keys(theirs)
    lines_o, lines_t = ours.splitlines(True), theirs.splitlines(True)
    if len(ok) != len(lines_o) or len(tk) != len(lines_t):
        return None
    if set(ok) | set(tk) <= {"description", "version"}:
        return "".join(brand(l) if KEY.match(l).group(1) == "description" else l for l in lines_t)
    if all(k.startswith("@") or re.fullmatch(r"[a-z0-9][\w.-]*", k) for k in ok + tk) and not ({"name", "version", "description", "main", "type"} & set(ok + tk)):
        merged: dict[str, str] = {}
        theirs_by_key = {KEY.match(l).group(1): l.rstrip("\n").rstrip(",") for l in lines_t}
        for line in lines_o:
            merged[KEY.match(line).group(1)] = line.rstrip("\n").rstrip(",")
        for k, line in theirs_by_key.items():
            # Both sides changed the same key: keep the higher version spec, so a
            # fork bump is never lowered back to upstream's older pin.
            merged[k] = line if k not in merged else max(merged[k], line, key=version_key)
        names = [k for k in merged if k not in REMOVED]
        indent_tail = lines_t[-1] if lines_t else lines_o[-1]
        last_has_comma = indent_tail.rstrip("\n").endswith(",")
        out = []
        for i, k in enumerate(sorted(names)):
            comma = "," if (i < len(names) - 1 or last_has_comma) else ""
            out.append(merged[k] + comma + "\n")
        return "".join(out)
    return None


def resolve_file(path: Path, dry: bool) -> tuple[int, int]:
    text = path.read_text()
    done = left = 0

    def sub(m: re.Match[str]) -> str:
        nonlocal done, left
        ours, theirs = m.group(1), m.group(2)
        out = resolve_package_json(ours, theirs) if path.name == "package.json" else None
        if out is None:
            left += 1
            return m.group(0)
        done += 1
        return out

    new = HUNK.sub(sub, text)
    if done and not dry:
        path.write_text(new)
        if left == 0:
            subprocess.run(["git", "add", "--", str(path)], check=True)
    return done, left


def main() -> None:
    args = [a for a in sys.argv[1:] if a != "--dry-run"]
    dry = "--dry-run" in sys.argv
    if not args:
        out = subprocess.run(["git", "diff", "--name-only", "--diff-filter=U"], capture_output=True, text=True, check=True).stdout
        args = out.split()
    total_done = 0
    for p in args:
        path = Path(p)
        if not path.is_file():
            continue
        done, left = resolve_file(path, dry)
        total_done += done
        if left:
            print(f"MANUAL {left:3d} hunk(s)  {p}")
    print(f"resolved {total_done} hunk(s)")


if __name__ == "__main__":
    main()
