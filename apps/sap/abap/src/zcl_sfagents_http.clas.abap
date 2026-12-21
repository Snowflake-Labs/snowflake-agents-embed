CLASS zcl_sfagents_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.

  PRIVATE SECTION.
    TYPES:
      BEGIN OF ty_user,
        name   TYPE string,
        locale TYPE string,
      END OF ty_user,
      BEGIN OF ty_settings,
        allow_writeback TYPE abap_bool,
        writeback_kinds TYPE string_table,
        updatable_fields TYPE string_table,
        create_objects  TYPE string_table,
        agent_fqn       TYPE string,
      END OF ty_settings,
      BEGIN OF ty_config,
        csrf        TYPE string,
        edge_origin TYPE string,
        system      TYPE string,
        user     TYPE ty_user,
        settings TYPE ty_settings,
      END OF ty_config,
      BEGIN OF ty_launch,
        code       TYPE string,
        expires_in TYPE i,
      END OF ty_launch,
      BEGIN OF ty_error,
        error TYPE string,
      END OF ty_error,
      BEGIN OF ty_object_ref,
        semantic_object TYPE string,
        key             TYPE string,
      END OF ty_object_ref.
    METHODS respond IMPORTING server TYPE REF TO if_http_server status TYPE i body TYPE string.
    METHODS fail IMPORTING server TYPE REF TO if_http_server status TYPE i message TYPE string.
    METHODS csrf_token IMPORTING server TYPE REF TO if_http_server RETURNING VALUE(token) TYPE string.
    METHODS config IMPORTING server TYPE REF TO if_http_server RETURNING VALUE(json) TYPE string.
    METHODS to_json IMPORTING data TYPE any RETURNING VALUE(text) TYPE string.
ENDCLASS.

CLASS zcl_sfagents_http IMPLEMENTATION.
  METHOD to_json.
    text = /ui2/cl_json=>serialize( data = data compress = abap_false pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).
  ENDMETHOD.

  METHOD respond.
    server->response->set_status( code = status reason = '' ).
    server->response->set_header_field( name = 'Content-Type' value = 'application/json; charset=utf-8' ).
    server->response->set_header_field( name = 'Cache-Control' value = 'no-store' ).
    server->response->set_header_field( name = 'X-Content-Type-Options' value = 'nosniff' ).
    server->response->set_cdata( body ).
  ENDMETHOD.

  METHOD fail.
    respond( server = server status = status body = to_json( VALUE ty_error( error = message ) ) ).
  ENDMETHOD.

  METHOD csrf_token.
    server->request->get_cookie( EXPORTING name = |SAP_SESSIONID_{ sy-sysid }_{ sy-mandt }| IMPORTING value = DATA(session) ).
    DATA(seed) = |{ sy-uname }:{ sy-sysid }:{ sy-mandt }:{ session }|.
    cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = seed IMPORTING ef_hashstring = DATA(hash) ).
    token = to_lower( hash ).
  ENDMETHOD.

  METHOD config.
    DATA(cfg) = VALUE ty_config(
      csrf = csrf_token( server )
      edge_origin = zcl_sfagents_cfg=>get( 'EDGE_ORIGIN' )
      system = |{ sy-sysid }/{ sy-mandt }|
      settings = VALUE #(
        allow_writeback = zcl_sfagents_cfg=>flag( 'WRITEBACK_ENABLED' )
        writeback_kinds = zcl_sfagents_cfg=>list( 'WRITEBACK_KINDS' )
        updatable_fields = zcl_sfagents_cfg=>field_names( 'UPDATABLE_FIELDS' )
        create_objects = zcl_sfagents_cfg=>list( 'CREATE_OBJECTS' )
        agent_fqn = zcl_sfagents_cfg=>get( 'AGENT_FQN' ) ) ).
    DATA iso TYPE c LENGTH 2.
    CALL FUNCTION 'CONVERSION_EXIT_ISOLA_OUTPUT' EXPORTING input = sy-langu IMPORTING output = iso.
    cfg-user = VALUE #( name = zcl_sfagents_jwt=>user_name( ) locale = to_lower( CONV string( iso ) ) ).
    IF cfg-user-name IS INITIAL.
      cfg-user-name = sy-uname.
    ENDIF.
    json = to_json( cfg ).
  ENDMETHOD.

  METHOD if_http_extension~handle_request.
    DATA(route) = to_lower( condense( val = server->request->get_header_field( '~path_info' ) ) ).
    SHIFT route LEFT DELETING LEADING '/'.
    DATA(method) = server->request->get_method( ).

    " A custom header forces a CORS preflight, which this service never answers: no cross-site page can call it.
    IF server->request->get_header_field( 'x-sfagents' ) <> '1'.
      fail( server = server status = 403 message = 'Missing X-SfAgents header' ).
      RETURN.
    ENDIF.
    DATA(site) = server->request->get_header_field( 'sec-fetch-site' ).
    IF site IS NOT INITIAL AND site <> 'same-origin' AND site <> 'none'.
      fail( server = server status = 403 message = 'Cross-site calls are refused' ).
      RETURN.
    ENDIF.
    IF zcl_sfagents_cfg=>user_allowed( ) = abap_false.
      fail( server = server status = 403 message = 'Your SAP user does not have the Snowflake Agents role' ).
      RETURN.
    ENDIF.

    TRY.
        CASE route.
          WHEN 'jwt'.
            IF method <> 'GET'.
              fail( server = server status = 405 message = 'GET only' ).
              RETURN.
            ENDIF.
            DATA(minted) = zcl_sfagents_jwt=>mint( ).
            respond( server = server status = 200 body = to_json( minted ) ).
          WHEN 'config'.
            IF method <> 'GET'.
              fail( server = server status = 405 message = 'GET only' ).
              RETURN.
            ENDIF.
            respond( server = server status = 200 body = config( server ) ).
          WHEN 'context'.
            IF method <> 'POST'.
              fail( server = server status = 405 message = 'POST only' ).
              RETURN.
            ENDIF.
            IF server->request->get_header_field( 'x-csrf-token' ) <> csrf_token( server ).
              fail( server = server status = 403 message = 'Invalid CSRF token' ).
              RETURN.
            ENDIF.
            DATA(ctx_req) = VALUE ty_object_ref( ).
            /ui2/cl_json=>deserialize( EXPORTING json = server->request->get_cdata( ) pretty_name = /ui2/cl_json=>pretty_mode-camel_case CHANGING data = ctx_req ).
            respond( server = server status = 200 body = zcl_sfagents_context=>read( semantic_object = ctx_req-semantic_object key = ctx_req-key ) ).
          WHEN 'action'.
            IF method <> 'POST'.
              fail( server = server status = 405 message = 'POST only' ).
              RETURN.
            ENDIF.
            IF server->request->get_header_field( 'x-csrf-token' ) <> csrf_token( server ).
              fail( server = server status = 403 message = 'Invalid CSRF token' ).
              RETURN.
            ENDIF.
            DATA(done) = zcl_sfagents_action=>execute( body = server->request->get_cdata( ) request_id = server->request->get_header_field( 'x-sfagents-request' ) ).
            respond( server = server status = 200 body = to_json( VALUE zcl_sfagents_action=>ty_result( summary = done ) ) ).
          WHEN 'gui-code'.
            " A single-use launch code for the caller's own SAP GUI page (the same code ZSFAGENTS_GUI issues); used by the live e2e.
            IF method <> 'POST'.
              fail( server = server status = 405 message = 'POST only' ).
              RETURN.
            ENDIF.
            IF server->request->get_header_field( 'x-csrf-token' ) <> csrf_token( server ).
              fail( server = server status = 403 message = 'Invalid CSRF token' ).
              RETURN.
            ENDIF.
            respond( server = server status = 200 body = to_json( VALUE ty_launch( code = zcl_sfagents_launch=>create( ) expires_in = zcl_sfagents_launch=>code_ttl_s ) ) ).
          WHEN 'issuer'.
            IF zcl_sfagents_cfg=>user_allowed( role_item = 'ADMIN_ROLE' role_default = 'ZSFAGENTS_ADMIN' ) = abap_false.
              fail( server = server status = 403 message = 'Admin role required' ).
              RETURN.
            ENDIF.
            respond( server = server status = 200 body = to_json( zcl_sfagents_jwt=>issuer_info( ) ) ).
          WHEN OTHERS.
            fail( server = server status = 404 message = 'Unknown route' ).
        ENDCASE.
      CATCH zcx_sfagents INTO DATA(err).
        fail( server = server status = err->http_status message = err->detail ).
    ENDTRY.
  ENDMETHOD.
ENDCLASS.
