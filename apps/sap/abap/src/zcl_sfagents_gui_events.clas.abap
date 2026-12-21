CLASS zcl_sfagents_gui_events DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    "! Runs in the user's own SAP GUI session when the browser control raises an event (report ZSFAGENTS_GUI), so field reads and
    "! writes use that user's authorizations. The answer goes to a mailbox row (ZSFAGENTS_LCH, prefix R) that the anonymous GUI
    "! service hands to the page; a row lives 2 minutes. open_url is set when the user's front end should open a link.
    CLASS-METHODS handle
      IMPORTING kind TYPE string id TYPE string data TYPE string
      EXPORTING open_url TYPE string.

    "! The mailbox row for a user and request id, read once and removed. 404 when it is not there (yet).
    CLASS-METHODS take IMPORTING uname TYPE syuname id TYPE string RETURNING VALUE(payload) TYPE string RAISING zcx_sfagents.

  PRIVATE SECTION.
    TYPES:
      BEGIN OF ty_ref,
        semantic_object TYPE string,
        key             TYPE string,
      END OF ty_ref,
      BEGIN OF ty_url,
        action TYPE string,
        url    TYPE string,
      END OF ty_url.
    CLASS-METHODS mailbox_key IMPORTING uname TYPE syuname id TYPE string RETURNING VALUE(key) TYPE zsfagents_lch-launch_code.
    CLASS-METHODS put IMPORTING id TYPE string payload TYPE string.
    CLASS-METHODS failure IMPORTING message TYPE string status TYPE i RETURNING VALUE(json) TYPE string.
    CLASS-METHODS success IMPORTING data TYPE string RETURNING VALUE(json) TYPE string.
    CLASS-METHODS quote IMPORTING text TYPE string RETURNING VALUE(json) TYPE string.
ENDCLASS.

CLASS zcl_sfagents_gui_events IMPLEMENTATION.
  METHOD quote.
    json = `"` && escape( val = text format = cl_abap_format=>e_json_string ) && `"`.
  ENDMETHOD.

  METHOD failure.
    json = |\{"ok":false,"status":{ status },"error":{ quote( message ) }\}|.
  ENDMETHOD.

  METHOD success.
    json = |\{"ok":true,"data":{ data }\}|.
  ENDMETHOD.

  METHOD mailbox_key.
    cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = |R:{ uname }:{ id }| IMPORTING ef_hashstring = DATA(hash) ).
    key = |R{ substring( val = to_lower( hash ) len = 63 ) }|.
  ENDMETHOD.

  METHOD put.
    GET TIME STAMP FIELD DATA(now).
    DATA(row) = VALUE zsfagents_lch( client = sy-mandt launch_code = mailbox_key( uname = sy-uname id = id ) uname = sy-uname
      expires_at = cl_abap_tstmp=>add( tstmp = now secs = 120 ) is_used = abap_false payload = payload ).
    MODIFY zsfagents_lch FROM @row.
    COMMIT WORK.
  ENDMETHOD.

  METHOD take.
    IF NOT matches( val = id regex = '[0-9a-f]{32}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Invalid request id' http_status = 400 ).
    ENDIF.
    DATA(key) = mailbox_key( uname = uname id = id ).
    SELECT SINGLE payload FROM zsfagents_lch WHERE launch_code = @key INTO @payload.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'No answer yet' http_status = 404 ).
    ENDIF.
    DELETE FROM zsfagents_lch WHERE launch_code = @key.
    COMMIT WORK.
  ENDMETHOD.

  METHOD handle.
    CLEAR open_url.
    IF NOT matches( val = id regex = '[0-9a-f]{32}' ).
      RETURN.
    ENDIF.
    IF zcl_sfagents_cfg=>user_allowed( ) = abap_false.
      put( id = id payload = failure( message = 'Your SAP user does not have the Snowflake Agents role' status = 403 ) ).
      RETURN.
    ENDIF.
    TRY.
        CASE kind.
          WHEN 'context'.
            DATA(ref) = VALUE ty_ref( ).
            /ui2/cl_json=>deserialize( EXPORTING json = data pretty_name = /ui2/cl_json=>pretty_mode-camel_case CHANGING data = ref ).
            put( id = id payload = success( zcl_sfagents_context=>read( semantic_object = ref-semantic_object key = ref-key ) ) ).
          WHEN 'jwt'.
            " Signed here, in the user's own session, so the anonymous service user needs no access to the signing key.
            DATA(minted) = zcl_sfagents_jwt=>mint( ).
            put( id = id payload = success( /ui2/cl_json=>serialize( data = minted compress = abap_false pretty_name = /ui2/cl_json=>pretty_mode-camel_case ) ) ).
          WHEN 'action'.
            DATA(url) = VALUE ty_url( ).
            /ui2/cl_json=>deserialize( EXPORTING json = data pretty_name = /ui2/cl_json=>pretty_mode-camel_case CHANGING data = url ).
            IF url-action = 'openUrl'.
              " Navigation: the front end opens it. Only https links, and only when write-back is on for this kind.
              DATA(kinds) = zcl_sfagents_cfg=>list( 'WRITEBACK_KINDS' ).
              IF zcl_sfagents_cfg=>flag( 'WRITEBACK_ENABLED' ) = abap_false OR NOT line_exists( kinds[ table_line = 'openUrl' ] ).
                RAISE EXCEPTION NEW zcx_sfagents( detail = 'openUrl is not enabled on this SAP system' http_status = 403 ).
              ENDIF.
              IF NOT matches( val = url-url regex = 'https://[^\s]{1,1900}' ).
                RAISE EXCEPTION NEW zcx_sfagents( detail = 'Only https links can be opened' http_status = 400 ).
              ENDIF.
              open_url = url-url.
              put( id = id payload = success( `{"summary":"Opened the link."}` ) ).
            ELSEIF url-action = 'addNote' OR url-action = 'updateField' OR url-action = 'createDraft'.
              DATA(summary) = zcl_sfagents_action=>execute( body = data request_id = id ).
              put( id = id payload = success( |\{"summary":{ quote( summary ) }\}| ) ).
            ELSE.
              RAISE EXCEPTION NEW zcx_sfagents( detail = |{ url-action } is not available in SAP GUI| http_status = 400 ).
            ENDIF.
          WHEN OTHERS.
            RAISE EXCEPTION NEW zcx_sfagents( detail = 'Unknown event' http_status = 400 ).
        ENDCASE.
      CATCH zcx_sfagents INTO DATA(err).
        CLEAR open_url.
        put( id = id payload = failure( message = err->detail status = err->http_status ) ).
      CATCH cx_root INTO DATA(unexpected).
        CLEAR open_url.
        put( id = id payload = failure( message = 'SAP could not complete the request' status = 500 ) ).
    ENDTRY.
  ENDMETHOD.
ENDCLASS.
