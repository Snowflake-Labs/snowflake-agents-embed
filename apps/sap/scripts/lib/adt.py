#!/usr/bin/env python3
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
"""Run and deploy ABAP over ADT.

    python3 -I apps/sap/scripts/lib/adt.py run <env-file> <ClassName> <source.abap> [KEY=VALUE ...]
    python3 -I apps/sap/scripts/lib/adt.py deploy <env-file> <src-dir> [--package <name>]
    python3 -I apps/sap/scripts/lib/adt.py deploy-ui5 <env-file> <webapp-dir> <APP_NAME> [--package <name>]

run: create a throwaway class in $TMP, activate it, run it with classrun and delete it. {{KEY}} placeholders in the
source are replaced from the KEY=VALUE arguments (rendered in memory; nothing is written to disk).
deploy: create the package if missing, then create or update every table (*.tabl.asddls) and class (*.clas.abap) in
the directory and activate them together.

Reads SAP_BASE_URL, SAP_CLIENT, SAP_DEPLOY_USER, SAP_DEPLOY_PASSWORD and SAP_INSECURE_TLS from the env file
(apps/sap/.env). Nothing is hard-coded; the password is never printed. The class is created in $TMP and always deleted.
Ported from the SAP PoC tooling (openflow-sap-odp-odata/tools/adt_run.py) and made env-driven.
"""
import base64
import html
import os
import http.cookiejar
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def load_env(path):
    env = {}
    for line in open(path, encoding="utf8"):
        line = line.rstrip("\n")
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k] = v.strip().strip('"')
    return env


class Adt:
    def __init__(self, env):
        for key in ("SAP_BASE_URL", "SAP_CLIENT", "SAP_DEPLOY_USER", "SAP_DEPLOY_PASSWORD"):
            if not env.get(key):
                sys.exit(f"adt: {key} is not set in the env file")
        self.base = env["SAP_BASE_URL"].rstrip("/")
        self.client = env["SAP_CLIENT"]
        self.user = env["SAP_DEPLOY_USER"]
        raw = f"{self.user}:{env['SAP_DEPLOY_PASSWORD']}".encode()
        self.auth = "Basic " + base64.b64encode(raw).decode()
        ctx = ssl.create_default_context()
        if env.get("SAP_INSECURE_TLS") == "1":
            ctx = ssl._create_unverified_context()  # scripts only (self-signed CAL cert); the edge never does this
        jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), urllib.request.HTTPSHandler(context=ctx))
        self.csrf = ""

    def req(self, method, path, body=None, ctype=None, accept="*/*", extra=None):
        headers = {"Authorization": self.auth, "X-CSRF-Token": self.csrf or "fetch", "Accept": accept, "X-sap-adt-sessiontype": "stateful"}
        if ctype:
            headers["Content-Type"] = ctype
        headers.update(extra or {})
        sep = "&" if "?" in path else "?"
        data = body.encode() if isinstance(body, str) else body
        request = urllib.request.Request(f"{self.base}{path}{sep}sap-client={self.client}", data=data, method=method, headers=headers)
        try:
            resp = self.opener.open(request, timeout=120)
            token = resp.headers.get("X-CSRF-Token")
            if token and token != "Required":
                self.csrf = token
            return resp.status, resp.read().decode("utf8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf8", "replace")

    def lock(self, uri):
        s, d = self.req("POST", f"{uri}?_action=LOCK&accessMode=MODIFY", accept="application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result")
        m = re.search(r"<LOCK_HANDLE>([^<]+)", d)
        return urllib.parse.quote(html.unescape(m.group(1))) if m else None


def brief(tag, status, body, n=600):
    text = re.sub(r"<[^>]+>", " ", body)[:n].strip() if status >= 300 else ""
    print(f"[{tag}] {status} {text}")


def run_class(adt, name, source, values=None):
    for k, v in (values or {}).items():
        source = source.replace('{{' + k + '}}', v)
    # Secrets stay out of argv: a placeholder with no KEY=VALUE argument is read from the environment as ADT_<KEY>.
    for k in sorted(set(re.findall(r"{{([A-Z0-9_]+)}}", source))):
        if "ADT_" + k not in os.environ:
            print(f"adt: no value for {{{{{k}}}}} (pass {k}=... or set ADT_{k})")
            return 1
        source = source.replace('{{' + k + '}}', os.environ["ADT_" + k])
    low = name.lower()
    base = f"/sap/bc/adt/oo/classes/{low}"
    s, d = adt.req("GET", "/sap/bc/adt/discovery", accept="application/atomsvc+xml")
    brief("discovery", s, d)
    if s != 200:
        return 1
    meta = (
        '<?xml version="1.0" encoding="UTF-8"?><class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" '
        'xmlns:adtcore="http://www.sap.com/adt/core" adtcore:description="sfagents spike" adtcore:language="EN" '
        f'adtcore:name="{name}" adtcore:type="CLAS/OC" adtcore:masterLanguage="EN" adtcore:responsible="{adt.user}" '
        'class:final="true" class:visibility="public"><adtcore:packageRef adtcore:name="$TMP"/></class:abapClass>'
    )
    ct = "application/vnd.sap.adt.oo.classes.v4+xml"
    s, d = adt.req("POST", "/sap/bc/adt/oo/classes", meta, ct, f"{ct}, application/xml")
    brief("create", s, d)
    if s >= 300:
        return 1
    rc = 0
    try:
        lh = adt.lock(base)
        if not lh:
            print("[lock] failed")
            return 1
        s, d = adt.req("PUT", f"{base}/source/main?lockHandle={lh}", source, "text/plain; charset=utf-8")
        brief("source", s, d)
        if s >= 300:
            adt.req("POST", f"{base}?_action=UNLOCK&lockHandle={lh}")
            return 1
        s, d = adt.req("POST", f"{base}?_action=UNLOCK&lockHandle={lh}")
        act = (
            '<?xml version="1.0" encoding="UTF-8"?><adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">'
            f'<adtcore:objectReference adtcore:uri="{base}" adtcore:type="CLAS/OC" adtcore:name="{name}"/></adtcore:objectReferences>'
        )
        s, d = adt.req("POST", "/sap/bc/adt/activation?method=activate&preauditRequested=true", act, "application/xml", "application/xml")
        problems = re.findall(r'<msg[^>]*type="([EAW])"[^>]*>.*?<txt>([^<]*)</txt>', d, re.S) or re.findall(r"<chkl:msg[^>]*>.*?</chkl:msg>", d, re.S)
        print(f"[activate] {s} {'errors:' if problems else 'ok'}")
        for p in problems[:15]:
            print("   ", p if isinstance(p, str) else " ".join(p))
        if "type=\"E\"" in d or "chkl:type=\"E\"" in d:
            print(re.sub(r"<[^>]+>", " ", d)[:1500])
            return 1
        print("[activation response]", re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", d))[:800])
        # Activation can lag the classrun endpoint by a few seconds.
        for attempt in range(5):
            time.sleep(4)
            s, d = adt.req("POST", f"/sap/bc/adt/oo/classrun/{name}", accept="text/plain", extra={"X-sap-adt-sessiontype": "stateless"})
            if "does not implement" not in d and "For console output" not in d:
                break
        if "<html" in d[:200].lower():
            texts = re.findall(r'id="msgText">([^<]*)<', d)
            d = " | ".join(html.unescape(t.strip()) for t in texts if t.strip())
        print(f"[run] {s}\n{d}")
        rc = 0 if s == 200 and "does not implement" not in d and "For console output" not in d else 1
    finally:
        lh = adt.lock(base)
        if lh:
            s, d = adt.req("DELETE", f"{base}?lockHandle={lh}")
            brief("delete", s, d)
    return rc


ORDER = ("zcx_", "zcl_sfagents_cfg", "zcl_sfagents_jwt", "zcl_sfagents_launch", "zcl_sfagents_context", "zcl_sfagents_action",
         "zcl_sfagents_gui_events", "zcl_sfagents_gui_js", "zcl_sfagents_gui_http", "zcl_sfagents_http", "zsfagents_gui")


def object_kind(path):
    if path.endswith(".tabl.asddls"):
        return "table"
    if path.endswith(".clas.abap"):
        return "class"
    if path.endswith(".prog.abap"):
        return "program"
    return None


def activation_xml(refs):
    items = "".join(f'<adtcore:objectReference adtcore:uri="{uri}" adtcore:type="{typ}" adtcore:name="{name}"/>' for uri, typ, name in refs)
    return f'<?xml version="1.0" encoding="UTF-8"?><adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">{items}</adtcore:objectReferences>'


def ensure_package(adt, package):
    quoted = urllib.parse.quote(package.lower(), safe="")
    s, _ = adt.req("GET", f"/sap/bc/adt/packages/{quoted}", accept="application/vnd.sap.adt.packages.v2+xml, application/xml")
    if s == 200:
        return True
    ct = "application/vnd.sap.adt.packages.v2+xml"
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?><pak:package xmlns:pak="http://www.sap.com/adt/packages" xmlns:adtcore="http://www.sap.com/adt/core" '
        f'adtcore:description="Snowflake Agents for SAP" adtcore:language="EN" adtcore:name="{package}" adtcore:type="DEVC/K" adtcore:masterLanguage="EN" '
        f'adtcore:responsible="{adt.user}"><adtcore:packageRef adtcore:name="{package}"/><pak:attributes pak:packageType="development"/><pak:superPackage/>'
        '<pak:applicationComponent/><pak:transport><pak:softwareComponent pak:name="LOCAL"/><pak:transportLayer pak:name=""/></pak:transport>'
        "<pak:useAccesses/><pak:packageInterfaces/><pak:subPackages/></pak:package>"
    )
    s, d = adt.req("POST", "/sap/bc/adt/packages", xml, ct, f"{ct}, application/xml")
    brief("package", s, d)
    return s in (200, 201)


def put_object(adt, kind, name, source, package):
    low = name.lower()
    if kind == "table":
        base, typ, ct = f"/sap/bc/adt/ddic/tables/{low}", "TABL/DT", "application/vnd.sap.adt.tables.v2+xml"
        meta = (
            '<?xml version="1.0" encoding="UTF-8"?><blue:blueSource xmlns:blue="http://www.sap.com/wbobj/blue" xmlns:adtcore="http://www.sap.com/adt/core" '
            f'adtcore:description="Snowflake Agents {name[9:].lower()}" adtcore:language="EN" adtcore:name="{name}" adtcore:type="{typ}" '
            f'adtcore:masterLanguage="EN" adtcore:responsible="{adt.user}"><adtcore:packageRef adtcore:name="{package}"/></blue:blueSource>'
        )
        create = "/sap/bc/adt/ddic/tables"
    elif kind == "program":
        base, typ, ct = f"/sap/bc/adt/programs/programs/{low}", "PROG/P", "application/vnd.sap.adt.programs.programs.v2+xml"
        meta = (
            '<?xml version="1.0" encoding="UTF-8"?><program:abapProgram xmlns:program="http://www.sap.com/adt/programs/programs" xmlns:adtcore="http://www.sap.com/adt/core" '
            f'adtcore:description="Snowflake Agents in SAP GUI" adtcore:language="EN" adtcore:name="{name}" adtcore:type="{typ}" '
            f'adtcore:masterLanguage="EN" adtcore:responsible="{adt.user}"><adtcore:packageRef adtcore:name="{package}"/></program:abapProgram>'
        )
        create = "/sap/bc/adt/programs/programs"
    else:
        base, typ, ct = f"/sap/bc/adt/oo/classes/{low}", "CLAS/OC", "application/vnd.sap.adt.oo.classes.v4+xml"
        meta = (
            '<?xml version="1.0" encoding="UTF-8"?><class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:adtcore="http://www.sap.com/adt/core" '
            f'adtcore:description="Snowflake Agents {name[3:].lower()}" adtcore:language="EN" adtcore:name="{name}" adtcore:type="{typ}" '
            f'adtcore:masterLanguage="EN" adtcore:responsible="{adt.user}" class:final="true" class:visibility="public">'
            f'<adtcore:packageRef adtcore:name="{package}"/></class:abapClass>'
        )
        create = "/sap/bc/adt/oo/classes"
    s, _ = adt.req("GET", base, accept="application/xml, " + ct)
    if s != 200:
        s, d = adt.req("POST", create, meta, ct, f"{ct}, application/xml")
        brief(f"create {name}", s, d)
        if s >= 300:
            return None
    lh = adt.lock(base)
    if not lh:
        print(f"[lock {name}] failed")
        return None
    s, d = adt.req("PUT", f"{base}/source/main?lockHandle={lh}", source, "text/plain; charset=utf-8")
    brief(f"source {name}", s, d)
    adt.req("POST", f"{base}?_action=UNLOCK&lockHandle={lh}")
    return (base, typ, name) if s < 300 else None


def deploy(adt, src_dir, package):
    import os

    if not ensure_package(adt, package):
        return 1
    files = sorted(f for f in os.listdir(src_dir) if object_kind(f))
    rank = lambda f: (0 if f.endswith(".tabl.asddls") else 1, next((i for i, p in enumerate(ORDER) if f.startswith(p)), len(ORDER)), f)
    refs = []
    for f in sorted(files, key=rank):
        name = f.split(".")[0].upper()
        ref = put_object(adt, object_kind(f), name, open(os.path.join(src_dir, f), encoding="utf8").read(), package)
        if not ref:
            return 1
        refs.append(ref)
    s, d = adt.req("POST", "/sap/bc/adt/activation?method=activate&preauditRequested=true", activation_xml(refs), "application/xml", "application/xml")
    errors = re.findall(r'<msg [^>]*type="[EA]"[^>]*>.*?</msg>', d, re.S)
    for e in errors[:20]:
        print("   ", re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", e)).strip())
    print(f"[activate] {s} {'FAILED' if errors else 'ok'} ({len(refs)} objects)")
    return 1 if errors or s >= 300 else 0


def deploy_ui5(adt, webapp, app, package):
    import base64
    import io
    import os
    import zipfile

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for root, _, names in os.walk(webapp):
            for n in sorted(names):
                full = os.path.join(root, n)
                z.write(full, os.path.relpath(full, webapp))
    archive = base64.b64encode(buf.getvalue()).decode()
    svc = "/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV"
    s, d = adt.req("GET", f"{svc}/", accept="application/atomsvc+xml", extra={"X-CSRF-Token": "fetch"})
    if s != 200 or not adt.csrf:
        brief("ui5 csrf", s, d)
        return 1
    name_q = urllib.parse.quote(app)
    s, _ = adt.req("GET", f"{svc}/Repositories('{name_q}')", accept="application/atom+xml")
    exists = s == 200
    entry = (
        '<?xml version="1.0" encoding="utf-8"?><entry xmlns="http://www.w3.org/2005/Atom" '
        'xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">'
        f'<content type="application/xml"><m:properties><d:Name>{app}</d:Name><d:Package>{package}</d:Package>'
        f"<d:Description>Snowflake Agents for SAP (Unofficial)</d:Description><d:ZipArchive>{archive}</d:ZipArchive><d:Info/></m:properties></content></entry>"
    )
    common = "CodePage='UTF8'&CondenseMessagesInHttpResponseHeader=X&TransportRequest=&RequestTextForChangeRequest=Snowflake%20Agents"
    if exists:
        path, method = f"{svc}/Repositories('{name_q}')?{common}&DeleteFiles=true", "PUT"
    else:
        path, method = f"{svc}/Repositories?{common}&PackageName={urllib.parse.quote(package)}", "POST"
    s, d = adt.req(method, path, entry, "application/atom+xml", "application/atom+xml")
    brief(f"ui5 {'update' if exists else 'create'} {app}", s, d, 6000)
    return 0 if s in (200, 201, 204) else 1


def main(argv):
    if len(argv) >= 5 and argv[1] == "run":
        values = dict(a.split("=", 1) for a in argv[5:] if "=" in a)
        return run_class(Adt(load_env(argv[2])), argv[3], open(argv[4], encoding="utf8").read(), values)
    if len(argv) >= 4 and argv[1] == "deploy":
        env = load_env(argv[2])
        package = env.get("SAP_ABAP_PACKAGE") or "$ZSFAGENTS"
        if "--package" in argv:
            package = argv[argv.index("--package") + 1]
        adt = Adt(env)
        adt.req("GET", "/sap/bc/adt/discovery", accept="application/atomsvc+xml")
        return deploy(adt, argv[3], package)
    if len(argv) >= 5 and argv[1] == "deploy-ui5":
        env = load_env(argv[2])
        package = env.get("SAP_ABAP_PACKAGE") or "$ZSFAGENTS"
        if "--package" in argv:
            package = argv[argv.index("--package") + 1]
        return deploy_ui5(Adt(env), argv[3], argv[4], package)
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
