// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Host names that shared packages must not mention (see check-host-seams.mjs).
export const HOST_NAMES =
  /\b\w*(teams|tableau|sigma|power\s?bi|salesforce|sfdc|slack|web[-_]?sdk|service[-_]?now|jira|atlassian|abap|fiori|ushell|s4hana|sapui5|xsuaa)\w*\b/i

// "sap" is a substring of ordinary words (isApiPath, disappears), so it only counts as its own token, case-sensitively:
// sap-action, sapEvent, SAP_USER_MAP.
export const SAP_NAME = /(?<![A-Za-z])(?:sap(?![a-z])|Sap(?![a-z])|SAP)/

/** The host name found in a line of code, or null. */
export function hostNameIn(line) {
  return line.match(HOST_NAMES)?.[0] ?? line.match(SAP_NAME)?.[0] ?? null
}
