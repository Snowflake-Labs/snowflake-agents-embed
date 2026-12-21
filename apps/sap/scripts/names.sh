#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Names of every object the SAP install owns, in one place so the deploy scripts and teardown.sh can never disagree.
# bootstrap-snowflake.sql and service_spec.yml spell the same names; tests/dry-run.sh checks them.
# Source this file; it sets no shell options.
# shellcheck disable=SC2034  # read by the scripts that source this file

SAP_DB=AGENTS_SAP_APP_DB
SAP_SERVICE="${SAP_DB}.PUBLIC.AGENTS_SAP"
SAP_POOL=AGENTS_SAP_APP_POOL
SAP_EAI=AGENTS_SAP_EAI
SAP_IMAGE=agents-sap-app
SAP_OAUTH_INT=SAP_EDGE_OAUTH
SAP_USER_ROLE=AGENTS_SAP_USER
SAP_SVC_USER=AGENTS_SAP_SVC
SAP_WORKER_DEFAULT=agents-embed-sap

# Objects teardown.sh --abap may remove on the SAP system: nothing else, whatever .env says.
SAP_ICF_NODE=/sap/bc/zsfagents
SAP_ICF_NODE_GUI=/sap/bc/zsfagents_gui
SAP_GUI_PROGRAM=ZSFAGENTS_GUI
SAP_GUI_TCODE=ZSFAGENTS_GUI
SAP_GUI_SERVICE_USER=SFA_GUI_SVC
SAP_BSP=ZSFAGENTS_UI
SAP_ABAP_TABLES="ZSFAGENTS_CFG ZSFAGENTS_CTX ZSFAGENTS_LOG ZSFAGENTS_LCH"
SAP_ABAP_CLASSES="ZCX_SFAGENTS ZCL_SFAGENTS_CFG ZCL_SFAGENTS_JWT ZCL_SFAGENTS_CONTEXT ZCL_SFAGENTS_ACTION ZCL_SFAGENTS_HTTP ZCL_SFAGENTS_LAUNCH ZCL_SFAGENTS_GUI_EVENTS ZCL_SFAGENTS_GUI_JS ZCL_SFAGENTS_GUI_HTTP"
SAP_ABAP_ROLES="ZSFAGENTS_USER ZSFAGENTS_ADMIN"
SAP_E2E_USERS="SFA_E2E_AGT SFA_E2E_NOR SFA_E2E_UNM"

# Every sap-action write-back kind (WRITEBACK_KINDS in packages/sap-server/src/config.ts).
SAP_WRITEBACK_KINDS_ALL="openApp,openUrl,setFilter,addNote,updateField,createDraft"
