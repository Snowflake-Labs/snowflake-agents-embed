#!/usr/bin/env python3
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
"""Embed apps/sap/abap/gui/gui.js in the ABAP class ZCL_SFAGENTS_GUI_JS (the anonymous GUI service has no static file store).

    python3 -I apps/sap/scripts/lib/gen_gui_js.py [--check]

--check exits 1 if the generated class differs from the committed one (CI).
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "abap/gui/gui.js"
OUT = ROOT / "abap/src/zcl_sfagents_gui_js.clas.abap"
CHUNK = 150


def render():
    body = []
    for line in SRC.read_text(encoding="utf8").replace("\t", "  ").split("\n"):
        line = line.rstrip()
        for i in range(0, max(len(line), 1), CHUNK):
            piece = line[i:i + CHUNK]
            if piece:
                body.append("    js = js && `" + piece.replace("`", "``") + "`.")
        body.append("    js = js && cl_abap_char_utilities=>newline.")
    return (
        "CLASS zcl_sfagents_gui_js DEFINITION PUBLIC FINAL CREATE PUBLIC.\n"
        "  PUBLIC SECTION.\n"
        '    "! The bridge script of the SAP GUI page. Generated from apps/sap/abap/gui/gui.js by scripts/lib/gen_gui_js.py: do not edit.\n'
        "    CLASS-METHODS source RETURNING VALUE(js) TYPE string.\n"
        "ENDCLASS.\n\n"
        "CLASS zcl_sfagents_gui_js IMPLEMENTATION.\n"
        "  METHOD source.\n" + "\n".join(body) + "\n  ENDMETHOD.\nENDCLASS.\n"
    )


if __name__ == "__main__":
    text = render()
    if "--check" in sys.argv:
        sys.exit(0 if OUT.exists() and OUT.read_text(encoding="utf8") == text else 1)
    OUT.write_text(text, encoding="utf8")
    print(f"wrote {OUT.relative_to(ROOT)} ({len(text.splitlines())} lines)")
