#!/usr/bin/env python3
"""Publish a .twb or .twbx to Tableau Cloud. Reads TABLEAU_* from a dotenv file. Never prints secrets."""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import tempfile
import uuid
import zipfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

API = "3.21"
NS = {"t": "http://tableau.com/api"}
ET.register_namespace("", "http://tableau.com/api")


def load_dotenv(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        env[key.strip()] = val.strip().strip("'").strip('"')
    return env


def redact(text: str) -> str:
    text = re.sub(r"(personalAccessToken(?:Name|Secret)|token)=\"[^\"]*\"", r'\1="***"', text, flags=re.I)
    text = re.sub(r"[A-Za-z0-9+/=_-]{24,}", "***", text)
    return text[:4000]


def xml_text(el: ET.Element | None) -> str:
    if el is None or el.text is None:
        return ""
    return el.text.strip()


def find(root: ET.Element, path: str) -> ET.Element | None:
    el = root.find(path, NS)
    if el is not None:
        return el
    clark = path.replace("t:", "{http://tableau.com/api}")
    return root.find(clark)


def findall(root: ET.Element, path: str) -> list[ET.Element]:
    hits = root.findall(path, NS)
    return hits if hits else root.findall(path.replace("t:", ""))


def parse_host_and_site(tableau_url: str) -> tuple[str, str]:
    raw = tableau_url.strip()
    if "://" not in raw:
        raw = "https://" + raw
    parsed = urlparse(raw)
    host = f"{parsed.scheme}://{parsed.netloc}"
    site = ""
    m = re.search(r"/site/([^/#?]+)", parsed.fragment or parsed.path or "")
    if m:
        site = m.group(1)
    return host.rstrip("/"), site


def request(method: str, url: str, *, token: str | None = None, data: bytes | None = None, content_type: str | None = None) -> bytes:
    headers = {"Accept": "application/xml"}
    if token:
        headers["X-Tableau-Auth"] = token
    if content_type:
        headers["Content-Type"] = content_type
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=180) as resp:
            return resp.read()
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {exc.code} {method} {url.split('?')[0]}: {redact(body)}") from None


def signin(host: str, site: str, token_name: str, token_secret: str) -> tuple[str, str, str]:
    payload = (
        "<tsRequest><credentials "
        f'personalAccessTokenName="{escape(token_name)}" '
        f'personalAccessTokenSecret="{escape(token_secret)}">'
        f'<site contentUrl="{escape(site)}"/></credentials></tsRequest>'
    ).encode()
    raw = request("POST", f"{host}/api/{API}/auth/signin", data=payload, content_type="application/xml")
    root = ET.fromstring(raw)
    creds = find(root, "t:credentials")
    if creds is None:
        raise SystemExit("signin: missing credentials in response")
    token = creds.attrib.get("token") or ""
    site_el = find(creds, "t:site")
    user_el = find(creds, "t:user")
    site_id = site_el.attrib.get("id", "") if site_el is not None else ""
    user_id = user_el.attrib.get("id", "") if user_el is not None else ""
    if not token or not site_id:
        tags = [e.tag.split("}")[-1] for e in root.iter()]
        keys = list(creds.attrib.keys()) if creds is not None else []
        raise SystemExit(f"signin: missing token or site id (tags={tags[:12]} creds_attrs={keys})")
    return token, site_id, user_id


def signout(host: str, token: str) -> None:
    try:
        request("POST", f"{host}/api/{API}/auth/signout", token=token, data=b"")
    except SystemExit:
        pass


def list_projects(host: str, token: str, site_id: str) -> list[ET.Element]:
    projects: list[ET.Element] = []
    page = 1
    while True:
        qs = urlencode({"pageSize": 100, "pageNumber": page})
        raw = request("GET", f"{host}/api/{API}/sites/{site_id}/projects?{qs}", token=token)
        root = ET.fromstring(raw)
        batch = findall(root, "t:projects/t:project")
        projects.extend(batch)
        pag = find(root, "t:pagination")
        total = int(pag.attrib.get("totalAvailable", len(projects))) if pag is not None else len(projects)
        if len(projects) >= total or not batch:
            break
        page += 1
    return projects


def pick_project(projects: list[ET.Element], wanted: str) -> ET.Element:
    wanted_l = wanted.strip().lower()
    aliases = {wanted_l, wanted_l.replace(" ", ""), "personal space", "personalspace"}
    for p in projects:
        name = (p.attrib.get("name") or "").strip()
        if name.lower() in aliases or name.lower().replace(" ", "") == wanted_l:
            return p
    if wanted_l.replace(" ", "") == "personalspace":
        for p in projects:
            if (p.attrib.get("name") or "").strip().lower() == "default":
                print("note: project personalSpace is not in the REST catalog; using default", file=sys.stderr)
                return p
    names = ", ".join(sorted({p.attrib.get("name", "") for p in projects})[:20])
    raise SystemExit(f"project {wanted!r} not found. Sample names: {names}")


def publish_workbook(host: str, token: str, site_id: str, project_id: str, twb: Path, name: str) -> ET.Element:
    boundary = f"----tableau-{uuid.uuid4().hex}"
    safe_name = escape(name, {'"': "&quot;"})
    xml_payload = (
        f"<tsRequest><workbook name=\"{safe_name}\" showTabs=\"true\">"
        f"<project id=\"{escape(project_id)}\"/></workbook></tsRequest>"
    )
    filename = twb.name
    file_bytes = twb.read_bytes()
    parts = [
        f"--{boundary}\r\nContent-Disposition: name=\"request_payload\"\r\nContent-Type: text/xml\r\n\r\n{xml_payload}\r\n",
        (
            f"--{boundary}\r\nContent-Disposition: name=\"tableau_workbook\"; filename=\"{filename}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        + file_bytes
        + b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    body = parts[0].encode() + parts[1] + parts[2]
    url = (
        f"{host}/api/{API}/sites/{site_id}/workbooks"
        "?overwrite=true&skipConnectionCheck=true"
    )
    raw = request(
        "POST",
        url,
        token=token,
        data=body,
        content_type=f"multipart/mixed; boundary={boundary}",
    )
    root = ET.fromstring(raw)
    wb = find(root, "t:workbook")
    if wb is None:
        raise SystemExit("publish: missing workbook in response")
    return wb


def query_views(host: str, token: str, site_id: str, workbook_id: str) -> list[ET.Element]:
    raw = request("GET", f"{host}/api/{API}/sites/{site_id}/workbooks/{workbook_id}/views", token=token)
    root = ET.fromstring(raw)
    return findall(root, "t:views/t:view")


def find_workbook(host: str, token: str, site_id: str, name: str) -> ET.Element:
    qs = urlencode({"filter": f"name:eq:{name}"})
    raw = request("GET", f"{host}/api/{API}/sites/{site_id}/workbooks?{qs}", token=token)
    hits = findall(ET.fromstring(raw), "t:workbooks/t:workbook")
    if len(hits) != 1:
        raise SystemExit(f"expected one published workbook named {name!r}, found {len(hits)}")
    return hits[0]


# The extension zone stores its URL as extension-url='<origin>/index.html', param='[...].[<origin>/index.html]'
# and, in the embedded manifest, <url><origin>/index.html</url>.
EDGE_RE = re.compile(r"(extension-url='|\]\.\[|<url>)(https://[^/'\]<]+)(/index\.html)")


def retarget_edge(twb_text: str, edge: str) -> tuple[str, list[str]]:
    old = sorted({m.group(2) for m in EDGE_RE.finditer(twb_text)})
    if not old:
        raise SystemExit("no extension zone URL found in the workbook")
    return EDGE_RE.sub(lambda m: m.group(1) + edge + m.group(3), twb_text), old


PARAMS_DS_RE = re.compile(r"(<datasource hasconnection='false' inline='true' name='Parameters'[^>]*>\s*<aliases enabled='yes' />)")


def inject_server_username(twb_text: str, username: str) -> str:
    """Add a TableauServerUsername string parameter (external-oauth reads the Tableau user from it)."""
    if "caption='TableauServerUsername'" in twb_text:
        return twb_text
    if not re.fullmatch(r"[A-Za-z0-9._@+-]{1,256}", username):
        raise SystemExit("--server-username has unsupported characters")
    col = (
        f"\n      <column caption='TableauServerUsername' datatype='string' name='[TableauServerUsername]' "
        f"param-domain-type='any' role='measure' type='nominal' value='&quot;{username}&quot;'>"
        f"\n        <calculation class='tableau' formula='&quot;{username}&quot;' />\n      </column>"
    )
    new, n = PARAMS_DS_RE.subn(lambda m: m.group(1) + col, twb_text, count=1)
    if n != 1:
        raise SystemExit("no top-level Parameters datasource found to add TableauServerUsername to")
    return new


def download_as_template(host: str, token: str, site_id: str, name: str, edge: str, out: Path, server_username: str = "") -> list[str]:
    """Download a published workbook and write it, with its extension zones pointed at edge, to out (.twb or .twbx)."""
    wb = find_workbook(host, token, site_id, name)
    data = request("GET", f"{host}/api/{API}/sites/{site_id}/workbooks/{wb.attrib['id']}/content?includeExtract=false", token=token)
    if data[:2] != b"PK":
        text, old = retarget_edge(data.decode("utf-8"), edge)
        if server_username:
            text = inject_server_username(text, server_username)
        out.write_text(text, encoding="utf-8")
        return old
    src = zipfile.ZipFile(io.BytesIO(data))
    twbs = [n for n in src.namelist() if n.endswith(".twb")]
    if len(twbs) != 1:
        raise SystemExit(f"expected one .twb in the downloaded package, found {len(twbs)}")
    old: list[str] = []
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            body = src.read(item.filename)
            if item.filename == twbs[0]:
                text, old = retarget_edge(body.decode("utf-8"), edge)
                if server_username:
                    text = inject_server_username(text, server_username)
                body = text.encode("utf-8")
            dst.writestr(item, body)
    return old


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--env", default=".env")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--twb")
    # Unpublish a workbook by exact name (teardown). Absent is not an error; the base template is refused.
    src.add_argument("--delete", metavar="NAME")
    # Use a workbook already published on the site as the template (keeps its data connections).
    src.add_argument("--from-published", metavar="NAME")
    parser.add_argument("--edge-url", help="with --from-published: point the extension zones at this edge origin")
    parser.add_argument("--server-username", default="", help="with --from-published: add a TableauServerUsername parameter with this value (external-oauth)")
    parser.add_argument("--check", action="store_true", help="with --delete: report whether it exists, delete nothing")
    # Overwrites a workbook of the same name in the project.
    parser.add_argument("--name", default="Superstore-snowflake-agents")
    args = parser.parse_args()
    env_path = Path(args.env)
    if not env_path.is_file():
        raise SystemExit(f"missing env file {env_path}")
    twb = Path(args.twb) if args.twb else None
    if twb is not None and not twb.is_file():
        raise SystemExit(f"missing workbook {twb}")
    if args.from_published:
        if not args.edge_url or not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", args.edge_url):
            raise SystemExit("--from-published needs --edge-url as a bare https origin")
        if args.from_published == args.name:
            raise SystemExit("--name must differ from --from-published; the template is never overwritten")

    env = {**os.environ, **load_dotenv(env_path)}
    tableau_url = env.get("TABLEAU_URL") or ""
    pat = env.get("TABLEAU_PAT") or ""
    project_name = env.get("TABLEAU_PROJECT") or "personalSpace"
    if not tableau_url or not pat:
        raise SystemExit("TABLEAU_URL and TABLEAU_PAT are required")
    token_name = env.get("TABLEAU_PAT_NAME") or ""
    if token_name:
        token_secret = pat
    elif ":" in pat:
        token_name, _, token_secret = pat.partition(":")
    else:
        raise SystemExit("TABLEAU_PAT must be tokenName:tokenSecret, or set TABLEAU_PAT_NAME")
    host, site = parse_host_and_site(tableau_url)
    if not site:
        raise SystemExit("could not parse site contentUrl from TABLEAU_URL")

    token, site_id, _user_id = signin(host, site, token_name, token_secret)
    if args.delete:
        try:
            if args.delete == "Superstore-snowflake-agents":
                raise SystemExit("refusing to delete the base template workbook")
            qs = urlencode({"filter": f"name:eq:{args.delete}"})
            raw = request("GET", f"{host}/api/{API}/sites/{site_id}/workbooks?{qs}", token=token)
            hits = findall(ET.fromstring(raw), "t:workbooks/t:workbook")
            if not hits:
                print(json.dumps({"deleted": 0, "name": args.delete}))
                return 0
            if len(hits) > 1:
                raise SystemExit(f"{len(hits)} workbooks named {args.delete!r}; refusing to guess")
            if args.check:
                print(json.dumps({"deleted": 1, "name": args.delete, "check": True}))
                return 0
            request("DELETE", f"{host}/api/{API}/sites/{site_id}/workbooks/{hits[0].attrib['id']}", token=token)
            print(json.dumps({"deleted": 1, "name": args.delete}))
            return 0
        finally:
            signout(host, token)
    tmpdir = None
    try:
        replaced: list[str] = []
        if args.from_published:
            tmpdir = tempfile.TemporaryDirectory()
            twb = Path(tmpdir.name) / f"{args.name}.twbx"
            replaced = download_as_template(host, token, site_id, args.from_published, args.edge_url, twb, args.server_username)
            # Name the file .twb when the download was a bare workbook.
            if twb.read_bytes()[:2] != b"PK":
                twb = twb.rename(twb.with_suffix(".twb"))
        assert twb is not None
        projects = list_projects(host, token, site_id)
        project = pick_project(projects, project_name)
        project_id = project.attrib["id"]
        wb = publish_workbook(host, token, site_id, project_id, twb, args.name)
        wb_id = wb.attrib.get("id", "")
        wb_name = wb.attrib.get("name", "")
        wb_content = wb.attrib.get("contentUrl", "")
        views = query_views(host, token, site_id, wb_id)
        view_payload = []
        for v in views:
            content = v.attrib.get("contentUrl", "")
            view_payload.append(
                {
                    "id": v.attrib.get("id", ""),
                    "name": v.attrib.get("name", ""),
                    "contentUrl": content,
                    "url": f"{host}/#/site/{site}/views/{content}" if content else "",
                }
            )
        out = {
            "host": host,
            "site": site,
            "project": {"id": project_id, "name": project.attrib.get("name", "")},
            "workbook": {
                "id": wb_id,
                "name": wb_name,
                "contentUrl": wb_content,
                "url": f"{host}/#/site/{site}/workbooks/{wb_content}" if wb_content else "",
            },
            "views": view_payload,
        }
        if args.from_published:
            out["template"] = {"name": args.from_published, "replacedEdges": replaced, "edge": args.edge_url}
        print(json.dumps(out, indent=2))
    finally:
        signout(host, token)
        if tmpdir is not None:
            tmpdir.cleanup()
    return 0


if __name__ == "__main__":
    sys.exit(main())
