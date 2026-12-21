#!/usr/bin/env python3
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
"""Fail if a host Dockerfile copies the wrong workspaces or drops USER node.

The runtime package's workspace dependencies (transitively) decide what each runner stage
needs: every source-only shared package must have its package.json and src/ copied, and no
other workspace may appear except the SPA whose dist/ the image serves. The builder stage
may copy only the manifests of the packages it builds and their workspace dependencies.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCOPES = ("@snowflake-agents-embed/", "@snowflake-agents/")

# Dockerfile -> (runtime package, packages the builder builds)
IMAGES = {
    "apps/teams/Dockerfile": ("server", ("server", "tab")),
    "apps/teams/edge.Dockerfile": ("teams-edge", ("tab",)),
    "apps/tableau/Dockerfile": ("tableau-server", ("tableau-server", "tableau")),
    "apps/tableau/edge.Dockerfile": ("tableau-edge", ("tableau",)),
    "apps/sigma/Dockerfile": ("sigma-server", ("sigma-server", "sigma")),
    "apps/sigma/edge.Dockerfile": ("sigma-edge", ("sigma",)),
    "apps/salesforce/Dockerfile": ("salesforce-server", ("salesforce-server",)),
    "apps/salesforce/edge.Dockerfile": ("salesforce-edge", ("salesforce-edge",)),
    "apps/slack/Dockerfile": ("slack-server", ("slack-server",)),
    "apps/slack/edge.Dockerfile": ("slack-edge", ("slack",)),
    "apps/web-sdk/Dockerfile": ("web-sdk-server", ("web-sdk-server",)),
    "apps/web-sdk/edge.Dockerfile": ("web-sdk-edge", ("web-sdk", "web-sdk-client")),
    "apps/servicenow/Dockerfile": ("servicenow-server", ("servicenow-server",)),
    "apps/servicenow/edge.Dockerfile": ("servicenow-edge", ("servicenow",)),
    "apps/sap/Dockerfile": ("sap-server", ("sap-server",)),
    "apps/sap/edge.Dockerfile": ("sap-edge", ("sap",)),
    "apps/jira/Dockerfile": ("jira-server", ("jira-server",)),
    "apps/jira/edge.Dockerfile": ("jira-edge", ("jira-edge",)),
}

# Images of a host still being scaffolded: checked once the Dockerfile exists.
OPTIONAL: set[str] = set()


def package_dirs() -> dict[str, str]:
    """npm name -> directory under packages/, so the published client's second scope resolves."""
    out = {}
    for manifest in (ROOT / "packages").glob("*/package.json"):
        out[json.loads(manifest.read_text())["name"]] = manifest.parent.name
    return out


DIRS = package_dirs()


def workspace_deps(pkg: str) -> set[str]:
    """pkg plus every workspace it depends on at runtime, transitively."""
    seen: set[str] = set()
    stack = [pkg]
    while stack:
        name = stack.pop()
        if name in seen:
            continue
        seen.add(name)
        manifest = json.loads((ROOT / "packages" / name / "package.json").read_text())
        for dep in manifest.get("dependencies", {}):
            if dep.startswith(SCOPES) and dep in DIRS:
                stack.append(DIRS[dep])
    return seen


def stages(text: str) -> dict[str, str]:
    parts = re.split(r"^FROM .* AS (\w+)\s*$", text, flags=re.M)
    return {parts[i]: parts[i + 1] for i in range(1, len(parts), 2)}


def copied(stage: str, kind: str) -> set[str]:
    """Workspaces whose package.json (kind='manifest') or src/dist (kind='tree') is copied."""
    found = set()
    for line in stage.splitlines():
        if not line.startswith("COPY"):
            continue
        for name, rest in re.findall(r"packages/([\w-]+)/(\S*)", line):
            if (kind == "manifest") == rest.startswith("package.json"):
                found.add(name)
    return found


def check(path: str, runtime: str, builds: tuple[str, ...]) -> list[str]:
    text = (ROOT / path).read_text()
    st = stages(text)
    errors = []
    if "builder" not in st or "runner" not in st:
        return [f"{path}: expected builder and runner stages"]
    runner, builder = st["runner"], st["builder"]
    needed = workspace_deps(runtime)
    if not re.search(r"^USER node\s*$", runner, flags=re.M):
        errors.append(f"{path}: runner must end as USER node")

    spa = set(builds) - {runtime}
    for name in sorted(needed - copied(runner, "manifest")):
        errors.append(f"{path}: runner is missing packages/{name}/package.json")
    for name in sorted(needed - {runtime} - copied(runner, "tree")):
        errors.append(f"{path}: runner is missing packages/{name}/src")
    for name in sorted(copied(runner, "manifest") - needed):
        errors.append(f"{path}: runner copies unrelated packages/{name}/package.json")
    for name in sorted(copied(runner, "tree") - needed - spa):
        errors.append(f"{path}: runner copies unrelated packages/{name}")

    build_set = set().union(*(workspace_deps(b) for b in builds))
    for name in sorted(build_set - copied(builder, "manifest")):
        errors.append(f"{path}: builder is missing packages/{name}/package.json")
    for name in sorted(copied(builder, "manifest") - build_set):
        errors.append(f"{path}: builder copies unrelated packages/{name}/package.json")
    return errors


def main() -> int:
    errors = [
        e
        for path, (rt, builds) in IMAGES.items()
        if path not in OPTIONAL or (ROOT / path).exists()
        for e in check(path, rt, builds)
    ]
    for error in errors:
        print(error, flush=True)
    if errors:
        return 1
    print("ok  Dockerfiles copy only the workspaces they use and run as USER node")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
