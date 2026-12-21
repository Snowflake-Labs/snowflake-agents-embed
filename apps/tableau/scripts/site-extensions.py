#!/usr/bin/env python3
"""Add the e2e edges to the Tableau site's extension safe list (full data, no prompt).

  python3 apps/tableau/scripts/site-extensions.py [plan|apply|remove] [--yes] [--edge URL ...] [--env FILE]
          [--update-existing]

plan (default) changes nothing. apply needs --yes. Edges default to TABLEAU_EDGE_URL from every
apps/tableau/.env.e2e.<mode> overlay. Entries are only ever added: the PUT replaces the whole list, so
every existing entry and setting is sent back unchanged. An existing entry for an edge that is not
full data / no prompt is reported and left alone unless --update-existing. `remove --edge URL --yes` deletes
only the entries for the edges you name (--edge is required; it never defaults to the overlays; without --yes it only reports).
Signs in with TABLEAU_PAT from --env (default apps/tableau/.env); the PAT owner must be a Site Administrator.
Never prints secrets.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
APP = HERE.parent
_spec = importlib.util.spec_from_file_location("publish_workbook", HERE / "publish-workbook.py")
pw = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(pw)

API = "3.21"


def call(method: str, url: str, token: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"X-Tableau-Auth": token, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    try:
        with urlopen(Request(url, data=data, headers=headers, method=method), timeout=60) as resp:
            raw = resp.read()
    except HTTPError as exc:
        raise SystemExit(f"HTTP {exc.code} {method} {url}: {pw.redact(exc.read().decode('utf-8', 'replace'))}") from None
    return json.loads(raw) if raw else {}


def overlay_edges() -> list[str]:
    edges = []
    for f in sorted(APP.glob(".env.e2e.*")):
        if f.suffix == ".pem":
            continue
        edge = pw.load_dotenv(f).get("TABLEAU_EDGE_URL", "").rstrip("/")
        if edge:
            edges.append(edge)
    return edges


def entry_url(edge: str) -> str:
    edge = edge.rstrip("/")
    if not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", edge):
        raise SystemExit(f"edge must be a bare https origin, got {edge!r}")
    if edge.endswith(".pages.dev"):
        raise SystemExit(f"pages.dev hosts are not supported: {edge}")
    return f"{edge}/index.html"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", nargs="?", default="plan", choices=["plan", "apply", "remove"])
    ap.add_argument("--yes", action="store_true")
    ap.add_argument("--edge", action="append", default=[])
    ap.add_argument("--env", default=str(APP / ".env"))
    ap.add_argument("--update-existing", action="store_true")
    args = ap.parse_args()
    if args.cmd == "apply" and not args.yes:
        raise SystemExit("apply changes the site safe list; re-run with --yes after reviewing plan")

    if args.cmd == "remove":
        if not args.edge:
            raise SystemExit("remove needs an explicit --edge URL")
    wanted = sorted({entry_url(e) for e in (args.edge or overlay_edges())})
    if not wanted:
        raise SystemExit("no edges: pass --edge or create apps/tableau/.env.e2e.<mode> overlays")

    env = pw.load_dotenv(Path(args.env))
    host, site = pw.parse_host_and_site(env.get("TABLEAU_URL", ""))
    token_name, secret = env.get("TABLEAU_PAT_NAME", ""), env.get("TABLEAU_PAT", "")
    if not token_name:
        token_name, _, secret = secret.partition(":")
    if not (host and site and token_name and secret):
        raise SystemExit("TABLEAU_URL (with /site/<name>) and TABLEAU_PAT are required in " + args.env)

    token, site_id, _ = pw.signin(host, site, token_name, secret)
    try:
        url = f"{host}/api/{API}/sites/{site_id}/settings/extensions"
        settings = call("GET", url, token).get("extensionsSiteSettings", {})
        safe = list(settings.get("safeList") or [])
        by_url = {e.get("url", "").rstrip("/"): e for e in safe}
        changed = False
        if args.cmd == "remove":
            keep = [e for e in safe if e.get("url", "").rstrip("/") not in set(wanted)]
            gone = [u for u in wanted if u in by_url]
            for u in wanted:
                print(f"remove {u}" if u in by_url else f"absent {u}")
            if not gone:
                print("nothing to remove")
                return 0
            if not args.yes:
                print("plan: nothing changed (remove --yes to write)")
                return 0
            settings["safeList"] = keep
            call("PUT", url, token, {"extensionsSiteSettings": settings})
            after = {e.get("url", "").rstrip("/") for e in call("GET", url, token).get("extensionsSiteSettings", {}).get("safeList") or []}
            if any(u in after for u in wanted) or not (set(by_url) - set(wanted)) <= after:
                raise SystemExit("safe list check failed after removal")
            print(f"removed: {len(after)} entries remain")
            return 0
        if settings.get("extensionsEnabled") is not True:
            print("warn  extensions are disabled on this site; this script does not enable them")
        for u in wanted:
            cur = by_url.get(u)
            if cur is None:
                print(f"add   {u}")
                safe.append({"url": u, "fullDataAllowed": True, "promptNeeded": False})
                changed = True
            elif cur.get("fullDataAllowed") is True and cur.get("promptNeeded") is False:
                print(f"ok    {u}")
            elif args.update_existing:
                print(f"fix   {u} (full data, no prompt)")
                cur["fullDataAllowed"], cur["promptNeeded"] = True, False
                changed = True
            else:
                print(f"warn  {u} is listed without full data / no prompt; re-run with --update-existing")
        if not changed:
            print("safe list already has every edge")
            return 0
        if args.cmd == "plan":
            print("plan: nothing changed (apply --yes to write)")
            return 0
        settings["safeList"] = safe
        call("PUT", url, token, {"extensionsSiteSettings": settings})
        after = {e.get("url", "").rstrip("/") for e in call("GET", url, token).get("extensionsSiteSettings", {}).get("safeList") or []}
        missing = [u for u in wanted if u not in after]
        if missing or not set(by_url) <= after:
            raise SystemExit(f"safe list check failed after update (missing {missing})")
        print(f"applied: {len(after)} entries")
    finally:
        pw.signout(host, token)
    return 0


if __name__ == "__main__":
    sys.exit(main())
