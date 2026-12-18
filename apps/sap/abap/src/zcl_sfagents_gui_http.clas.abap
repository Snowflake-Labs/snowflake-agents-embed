CLASS zcl_sfagents_gui_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  "! Anonymous ICF service /sap/bc/zsfagents_gui for the SAP GUI browser control, which has no SAP session. Every route except
  "! `page` needs the GUI session token that `page` issues in exchange for a single-use, 60 second launch code. The service
  "! user of the node needs no authorizations beyond the Z tables, and nothing here reads business data: field reads and
  "! writes run in the user's own GUI session (ZCL_SFAGENTS_GUI_EVENTS).
  PUBLIC SECTION.
    INTERFACES if_http_extension.

  PRIVATE SECTION.
    TYPES:
      BEGIN OF ty_user,
        name   TYPE string,
        locale TYPE string,
      END OF ty_user,
      BEGIN OF ty_settings,
        allow_writeback  TYPE abap_bool,
        writeback_kinds  TYPE string_table,
        updatable_fields TYPE string_table,
        create_objects   TYPE string_table,
        agent_fqn        TYPE string,
      END OF ty_settings,
      BEGIN OF ty_config,
        system   TYPE string,
        user     TYPE ty_user,
        settings TYPE ty_settings,
      END OF ty_config,
      BEGIN OF ty_error,
        error TYPE string,
      END OF ty_error.
    METHODS reply IMPORTING server TYPE REF TO if_http_server status TYPE i body TYPE string ctype TYPE string DEFAULT 'application/json; charset=utf-8'.
    METHODS fail IMPORTING server TYPE REF TO if_http_server status TYPE i message TYPE string.
    METHODS json IMPORTING data TYPE any RETURNING VALUE(text) TYPE string.
    METHODS page IMPORTING server TYPE REF TO if_http_server RAISING zcx_sfagents.
    METHODS session_user IMPORTING server TYPE REF TO if_http_server RETURNING VALUE(uname) TYPE syuname RAISING zcx_sfagents.
ENDCLASS.

CLASS zcl_sfagents_gui_http IMPLEMENTATION.
  METHOD json.
    text = /ui2/cl_json=>serialize( data = data compress = abap_false pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).
  ENDMETHOD.

  METHOD reply.
    server->response->set_status( code = status reason = '' ).
    server->response->set_header_field( name = 'Content-Type' value = ctype ).
    server->response->set_header_field( name = 'Cache-Control' value = 'no-store' ).
    server->response->set_header_field( name = 'X-Content-Type-Options' value = 'nosniff' ).
    server->response->set_header_field( name = 'Referrer-Policy' value = 'no-referrer' ).
    server->response->set_cdata( body ).
  ENDMETHOD.

  METHOD fail.
    reply( server = server status = status body = json( VALUE ty_error( error = message ) ) ).
  ENDMETHOD.

  METHOD session_user.
    IF server->request->get_header_field( 'x-sfagents' ) <> '1'.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Missing X-SfAgents header' http_status = 403 ).
    ENDIF.
    uname = zcl_sfagents_launch=>user_of( server->request->get_header_field( 'x-sfagents-gui' ) ).
  ENDMETHOD.

  METHOD page.
    DATA(code) = server->request->get_form_field( 'code' ).
    DATA(so) = server->request->get_form_field( 'so' ).
    DATA(key) = server->request->get_form_field( 'key' ).
    IF so IS NOT INITIAL AND NOT matches( val = so regex = '[A-Za-z]{1,30}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Invalid object type' http_status = 400 ).
    ENDIF.
    IF key IS NOT INITIAL AND NOT matches( val = key regex = '[A-Za-z0-9_\-]{1,40}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Invalid object key' http_status = 400 ).
    ENDIF.
    DATA(edge) = zcl_sfagents_cfg=>get( 'EDGE_ORIGIN' ).
    IF NOT matches( val = edge regex = 'https://[A-Za-z0-9.\-]+(:[0-9]{1,5})?' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'EDGE_ORIGIN is not configured (ZSFAGENTS_CFG)' http_status = 500 ).
    ENDIF.
    " The code is spent here. A refresh of the page therefore fails: start the assistant again from SAP GUI.
    DATA(token) = zcl_sfagents_launch=>redeem( code ).
    TRY.
        DATA(nonce) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
      CATCH cx_uuid_error.
        RAISE EXCEPTION NEW zcx_sfagents( detail = 'Could not create a nonce' http_status = 500 ).
    ENDTRY.
    server->response->set_header_field( name = 'Content-Security-Policy'
      value = |default-src 'none'; script-src 'nonce-{ nonce }'; style-src 'nonce-{ nonce }'; frame-src { edge }; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'| ).
    DATA(css) = `html,body{margin:0;height:100%;background:#fff}iframe{border:0;width:100%;height:100%;display:block}form{display:none}`.
    DATA(vars) = |var SFA_GUI=\{"token":"{ token }","edge":"{ edge }","so":"{ so }","key":"{ key }"\};|.
    DATA(html) =
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Snowflake Agents</title>` &&
      |<style nonce="{ nonce }">{ css }</style></head><body>| &&
      `<iframe id="sfaFrame" title="Snowflake Agents" allow="clipboard-write" referrerpolicy="no-referrer"></iframe>` &&
      `<form id="sfaEvent" method="post" action="SAPEVENT:x"><input name="id"><input name="d"></form>` &&
      |<script nonce="{ nonce }">{ vars }{ zcl_sfagents_gui_js=>source( ) }</script></body></html>|.
    reply( server = server status = 200 body = html ctype = 'text/html; charset=utf-8' ).
  ENDMETHOD.

  METHOD if_http_extension~handle_request.
    DATA(route) = to_lower( condense( val = server->request->get_header_field( '~path_info' ) ) ).
    SHIFT route LEFT DELETING LEADING '/'.
    IF server->request->get_method( ) <> 'GET'.
      fail( server = server status = 405 message = 'GET only' ).
      RETURN.
    ENDIF.
    TRY.
        CASE route.
          WHEN 'page'.
            page( server ).
          WHEN 'config'.
            DATA(uname) = session_user( server ).
            DATA iso TYPE c LENGTH 2.
            CALL FUNCTION 'CONVERSION_EXIT_ISOLA_OUTPUT' EXPORTING input = sy-langu IMPORTING output = iso.
            DATA(cfg) = VALUE ty_config(
              system = |{ sy-sysid }/{ sy-mandt }|
              user = VALUE #( name = zcl_sfagents_jwt=>user_name( uname ) locale = to_lower( CONV string( iso ) ) )
              settings = VALUE #(
                allow_writeback = zcl_sfagents_cfg=>flag( 'WRITEBACK_ENABLED' )
                writeback_kinds = zcl_sfagents_cfg=>list( 'WRITEBACK_KINDS' )
                updatable_fields = zcl_sfagents_cfg=>field_names( 'UPDATABLE_FIELDS' )
                create_objects = zcl_sfagents_cfg=>list( 'CREATE_OBJECTS' )
                agent_fqn = zcl_sfagents_cfg=>get( 'AGENT_FQN' ) ) ).
            IF cfg-user-name IS INITIAL.
              cfg-user-name = uname.
            ENDIF.
            reply( server = server status = 200 body = json( cfg ) ).
          WHEN 'result'.
            DATA(who) = session_user( server ).
            reply( server = server status = 200 body = zcl_sfagents_gui_events=>take( uname = who id = server->request->get_form_field( 'id' ) ) ).
          WHEN OTHERS.
            fail( server = server status = 404 message = 'Unknown route' ).
        ENDCASE.
      CATCH zcx_sfagents INTO DATA(err).
        fail( server = server status = err->http_status message = err->detail ).
    ENDTRY.
  ENDMETHOD.
ENDCLASS.
