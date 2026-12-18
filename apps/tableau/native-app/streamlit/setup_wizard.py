import json
import streamlit as st
from snowflake.snowpark.context import get_active_session

st.set_page_config(page_title="Snowflake Agents for Tableau", layout="wide")
session = get_active_session()
tab_secrets, tab_auth, tab_network, tab_service, tab_ceiling, tab_trex, tab_allowlist = st.tabs(
    ["Secrets", "Auth mode", "Network", "Service", "Admin ceiling", "Download .trex", "Tableau allowlist"]
)

def set_secret(name: str, value: str) -> None:
    session.sql(
        f"ALTER SECRET CONFIG.{name} SET SECRET_STRING = %(v)s",
        params={"v": value},
    ).collect()


with tab_secrets:
    st.write("Paste secrets the Native App stores in CONFIG. Values are never shown after save.")
    shared = st.text_input("TABLEAU_SHARED_SECRET (32+ chars)", type="password")
    oauth_id = st.text_input("OAUTH_CLIENT_ID")
    oauth_key = st.text_area("OAUTH_CLIENT_PRIVATE_KEY")
    redirect = st.text_input("OAUTH_REDIRECT_URI", placeholder="https://your-edge.example/oauth/callback")
    agent = st.text_input("DEFAULT_AGENT_FQN")
    if st.button("Save secrets"):
        if shared:
            set_secret("TABLEAU_SHARED_SECRET", shared)
        if oauth_id:
            set_secret("OAUTH_CLIENT_ID", oauth_id)
        if oauth_key:
            set_secret("OAUTH_CLIENT_PRIVATE_KEY", oauth_key)
        if redirect:
            set_secret("OAUTH_REDIRECT_URI", redirect)
        if agent:
            set_secret("DEFAULT_AGENT_FQN", agent)
        st.success("Saved.")

with tab_auth:
    mode = st.selectbox("TABLEAU_AUTH_MODE", ["snowflake-oauth", "keypair-service", "local-pat"])
    st.caption("keypair-service and local-pat require an explicit opt-in flag on the service.")
    if st.button("Save auth mode note"):
        st.info(f"Set TABLEAU_AUTH_MODE={mode} in the service spec / Path A env, then roll the service.")

with tab_network:
    st.write("Network modes match Teams: public, hybrid, privatelink.")
    mode = st.selectbox("NETWORK_MODE", ["public", "hybrid", "privatelink"])
    if st.button("Set network mode"):
        session.call("CONFIG.SET_NETWORK_MODE", mode)
        st.success(f"NETWORK_MODE={mode}")
    st.markdown(
        """
Generate these in the consumer account (endpoint IDs are AWSVPCEID / AZURELINKID / GCPPSCID):

```sql
CREATE NETWORK RULE AGENTS_TABLEAU_PL_INGRESS_RULE MODE = INGRESS TYPE = AWSVPCEID VALUE_LIST = ('vpce-...');
CREATE NETWORK POLICY AGENTS_TABLEAU_PL_INGRESS_POLICY ALLOWED_NETWORK_RULE_LIST = ('AGENTS_TABLEAU_PL_INGRESS_RULE');
ALTER USER AGENTS_TABLEAU_SVC SET NETWORK_POLICY = AGENTS_TABLEAU_PL_INGRESS_POLICY;
```

Internal host mode also needs a COMPUTE_POOL rule on the OAuth integration. Known Teams gaps apply:
Snowflake error **395090** for user tokens in internal host mode, and endpoint-ID policies may not enforce.
"""
    )

with tab_service:
    origin = st.text_input("Edge origin (https)", placeholder="https://agents-embed-tableau.example")
    if st.button("Create / roll service") and origin:
        try:
            session.call("CONFIG.CREATE_SERVER_SERVICE", origin)
        except Exception:
            session.call("CONFIG.ROLL_SERVER_SERVICE", origin)
        st.success("Requested.")
    if st.button("Show server status"):
        st.json(session.call("CONFIG.GET_SERVER_STATUS"))

with tab_ceiling:
    allow_summary = st.checkbox("Allow summary data", value=True)
    max_rows = st.number_input("Max summary rows", min_value=1, max_value=10000, value=500)
    allow_wb = st.checkbox("Allow write-back", value=False)
    kinds = st.multiselect(
        "Allowed write-back kinds",
        ["applyFilter", "clearFilter", "changeParameter", "selectMarks"],
        default=[],
    )
    if st.button("Save admin ceiling"):
        payload = json.dumps(
            {
                "allowSummaryData": allow_summary,
                "maxSummaryRows": int(max_rows),
                "allowWriteback": allow_wb,
                "writebackKinds": kinds,
            }
        )
        set_secret("ADMIN_CEILING", payload)
        st.success("Saved.")

with tab_trex:
    edge = st.text_input("Edge URL for the .trex", placeholder="https://agents-embed-tableau.example")
    if edge:
        st.download_button(
            "Download snowflake-agents.trex",
            data=f'''<?xml version="1.0" encoding="utf-8"?>
<manifest manifest-version="0.1" xmlns="http://www.tableau.com/xml/extension_manifest">
  <dashboard-extension id="com.snowflake.agents.tableau" extension-version="0.1.0">
    <default-locale>en_US</default-locale>
    <name resource-id="name"/>
    <description resource-id="description"/>
    <author name="Snowflake Inc." organization="Snowflake" website="https://www.snowflake.com"/>
    <min-api-version>1.17</min-api-version>
    <source-location><url>{edge.rstrip("/")}/index.html</url></source-location>
    <icon/>
    <permissions><permission>full data</permission></permissions>
    <context-menu><configure-context-menu-item /></context-menu>
  </dashboard-extension>
  <resources>
    <resource id="name"><text locale="en_US">Snowflake Agents for Tableau (Unofficial)</text></resource>
    <resource id="description"><text locale="en_US">Chat with a Cortex Agent from a Tableau dashboard.</text></resource>
  </resources>
</manifest>
''',
            file_name="snowflake-agents.trex",
            mime="application/xml",
        )

with tab_allowlist:
    st.markdown(
        """
A Tableau Cloud/Server site admin must allowlist the extension URL with **full data** permission:

1. Settings → Extensions
2. Add the edge origin (the URL in the .trex `source-location`)
3. Grant **full data** so summary data and selected marks can be read
"""
    )
