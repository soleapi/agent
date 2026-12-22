#!/usr/bin/env python3
"""Apply the fork's brand rewrites to text an upstream merge brought in.

    python3 -I .claude/skills/dsh-upstream-merge/scripts/brand_rewrite.py descriptions
    python3 -I .claude/skills/dsh-upstream-merge/scripts/brand_rewrite.py new-lines [--list] [paths...]

`descriptions` rewrites the "description" of every workspace package.json with
all fork-policy.json `brand_rewrites`.

`new-lines` rewrites only "DeepSeek Harness" (the product name; the fork leaves the
"DSH" abbreviation in copy) on lines that HEAD's version of the file does not
contain, so fork-owned text is never touched. Without paths it scans every file
the merge changed under packages/ and apps/ outside tests. `--list` only prints
the files it would change. Review the result: an executable or bundle name such
as "DeepSeek Harness.app" must become the fork's productName ("SoleAPI Agent"),
which this rule also produces, but protocol ids or upstream URLs must not change.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

POLICY = json.loads((Path(__file__).resolve().parent / "fork-policy.json").read_text())
ALL = [(re.compile(p), r) for p, r in POLICY["brand_rewrites"]]
NAME = [(re.compile(p), r) for p, r in POLICY["brand_rewrites"] if "Harness" in p]
DESC = re.compile(r'^(\s*"description":\s*")(.*)(",?\s*)$', re.M)


def apply(rules, text: str) -> str:
    for pattern, repl in rules:
        text = pattern.sub(repl, text)
    return text


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def descriptions() -> None:
    for path in git("ls-files", "package.json", "*/package.json").split():
        p = Path(path)
        text = p.read_text()
        new = DESC.sub(lambda m: m.group(1) + apply(ALL, m.group(2)) + m.group(3), text, count=1)
        if new != text:
            p.write_text(new)
            print(f"description  {path}")


def new_lines(paths: list[str], only_list: bool) -> None:
    if not paths:
        paths = [p for p in git("diff", "HEAD", "--name-only", "--", "packages", "apps").split()
                 if "/tests/" not in p and not p.endswith("package.json") and Path(p).is_file()]
    for path in paths:
        r = subprocess.run(["git", "show", f"HEAD:{path}"], capture_output=True, text=True)
        old = set(r.stdout.splitlines()) if r.returncode == 0 else set()
        try:
            lines = Path(path).read_text().splitlines(True)
        except UnicodeDecodeError:
            continue  # binary file
        out = [l if l.rstrip("\n") in old else apply(NAME, l) for l in lines]
        if out != lines:
            print(f"new-lines    {path}")
            if not only_list:
                Path(path).write_text("".join(out))


def main() -> None:
    mode, rest = sys.argv[1], sys.argv[2:]
    if mode == "descriptions":
        descriptions()
    elif mode == "new-lines":
        new_lines([a for a in rest if a != "--list"], "--list" in rest)
    else:
        sys.exit(f"unknown mode {mode}")


if __name__ == "__main__":
    main()
