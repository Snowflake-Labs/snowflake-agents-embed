#!/usr/bin/env python3
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
"""Render apps/<host>/service_spec.yml for one auth mode (the tag rules are in that file's header).

  render-spec.py --keys SPEC            print "val KEY" / "set KEY" for every .env key the spec reads
  render-spec.py SPEC OUT               render, reading the environment:
      AUTH_MODE, SECRET_SCHEMA, IMAGE_REF (":<tag>" or "@sha256:<digest>"), CORS_ORIGINS (comma-separated origins),
      SPECVAL_<KEY> (a "<env:KEY>" value; never a secret) and SPECSET_<KEY>=1 (an "if-set" key has a value).
Full-line comments are dropped. Exits non-zero, naming the key, when a value without a default is empty.
"""
import os
import re
import sys

TAG = re.compile(r"\s+#\s*((?:modes|if-set):.*)$")
PLACE = re.compile(r'"<env:([A-Z_][A-Z0-9_]*)(?:\|([^">]*))?>"')
IF_SET = re.compile(r"if-set:\s*([A-Z0-9_|]+)")


def wanted(tag, mode):
    for part in tag.split(";"):
        name, _, val = part.strip().partition(":")
        val = val.strip()
        if name == "modes" and mode not in val.split():
            return False
        if name == "if-set" and not any(os.environ.get("SPECSET_" + k) == "1" for k in val.split("|")):
            return False
    return True


def quote(v):
    return '"' + v.replace("\\", "\\\\").replace('"', '\\"') + '"'


def render(text, mode, schema, image_ref, origins):
    out, skip_indent = [], None
    for line in text.splitlines():
        indent = len(line) - len(line.lstrip())
        if skip_indent is not None:
            if line.strip() and indent > skip_indent:
                continue  # a child of a dropped list item
            skip_indent = None
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = TAG.search(line)
        if m:
            line = line[: m.start()]
            if not wanted(m.group(1), mode):
                if line.lstrip().startswith("- "):
                    skip_indent = indent
                continue

        def fill(mm):
            key, default = mm.group(1), mm.group(2)
            val = os.environ.get("SPECVAL_" + key, "")
            if val == "" and default is None:
                raise SystemExit(f"{key} is empty in .env (the {mode} spec needs it)")
            return quote(val if val != "" else default)

        out.append(PLACE.sub(fill, line))
    spec = "\n".join(out) + "\n"
    spec = re.sub(r"(image: \S+?):latest\b", lambda m: m.group(1) + image_ref, spec, count=1)
    spec = re.sub(r"(objectName: [A-Za-z0-9_]+)\.CONFIG\.", lambda m: m.group(1) + "." + schema + ".", spec)
    cors = ", ".join(quote(o.strip()) for o in origins.split(",") if o.strip())
    spec = re.sub(r"(Access-Control-Allow-Origin:\s*\[)[^\]]*(\])", lambda m: m.group(1) + cors + m.group(2), spec)
    left = re.search(r"<env:|<your-[a-z-]+>|REPLACE_WITH_", spec)
    if left:
        raise SystemExit(f"unrendered placeholder left in the spec near: {spec[left.start():left.start() + 40]!r}")
    return spec


def main(argv):
    if len(argv) == 3 and argv[1] == "--keys":
        text = "\n".join(ln for ln in open(argv[2], encoding="utf-8").read().splitlines() if not ln.lstrip().startswith("#"))
        for k in sorted({m.group(1) for m in PLACE.finditer(text)}):
            print("val", k)
        for k in sorted({k for m in IF_SET.finditer(text) for k in m.group(1).split("|")}):
            print("set", k)
        return 0
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    e = os.environ
    if not e.get("CORS_ORIGINS"):
        raise SystemExit("no CORS origin (set TAB_BASE_HOST/TAB_BASE_URL or ALLOWED_ORIGIN)")
    spec = render(open(argv[1], encoding="utf-8").read(), e["AUTH_MODE"], e.get("SECRET_SCHEMA") or "CONFIG",
                  e["IMAGE_REF"], e["CORS_ORIGINS"])
    with open(argv[2], "w", encoding="utf-8") as f:
        f.write(spec)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
