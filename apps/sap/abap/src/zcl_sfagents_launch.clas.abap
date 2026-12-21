CLASS zcl_sfagents_launch DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    CONSTANTS:
      code_ttl_s    TYPE i VALUE 60,
      session_ttl_s TYPE i VALUE 28800.

    "! Called in the user's own GUI session (report ZSFAGENTS_GUI): issues a single-use launch code that expires in 60 seconds.
    "! Only the SHA-256 of the code is stored.
    CLASS-METHODS create RETURNING VALUE(code) TYPE string RAISING zcx_sfagents.
    "! Called by the anonymous GUI service: the code is spent here, once. Unknown gives 403, spent or expired gives 410.
    "! The result is a session token for the browser control (8 hours), again stored only as a hash.
    CLASS-METHODS redeem IMPORTING code TYPE string RETURNING VALUE(token) TYPE string RAISING zcx_sfagents.
    "! The SAP user behind a session token, or 401.
    CLASS-METHODS user_of IMPORTING token TYPE string RETURNING VALUE(uname) TYPE syuname RAISING zcx_sfagents.

  PRIVATE SECTION.
    CLASS-METHODS key_of IMPORTING prefix TYPE string secret TYPE string RETURNING VALUE(key) TYPE zsfagents_lch-launch_code.
    CLASS-METHODS fresh_secret RETURNING VALUE(secret) TYPE string RAISING zcx_sfagents.
    CLASS-METHODS later IMPORTING seconds TYPE i RETURNING VALUE(stamp) TYPE timestamp.
ENDCLASS.

CLASS zcl_sfagents_launch IMPLEMENTATION.
  METHOD key_of.
    " 'L' + 63 hex of SHA-256 for launch codes, 'S' + 63 for sessions: the two can never collide.
    cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = secret IMPORTING ef_hashstring = DATA(hash) ).
    key = |{ prefix }{ substring( val = to_lower( hash ) len = 63 ) }|.
  ENDMETHOD.

  METHOD fresh_secret.
    TRY.
        secret = |{ cl_system_uuid=>create_uuid_c32_static( ) }{ cl_system_uuid=>create_uuid_c32_static( ) }|.
      CATCH cx_uuid_error INTO DATA(e).
        RAISE EXCEPTION NEW zcx_sfagents( detail = e->get_text( ) http_status = 500 ).
    ENDTRY.
    secret = to_lower( secret ).
  ENDMETHOD.

  METHOD later.
    GET TIME STAMP FIELD DATA(now).
    stamp = cl_abap_tstmp=>add( tstmp = now secs = seconds ).
  ENDMETHOD.

  METHOD create.
    IF zcl_sfagents_cfg=>user_allowed( ) = abap_false.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Your SAP user does not have the Snowflake Agents role' http_status = 403 ).
    ENDIF.
    GET TIME STAMP FIELD DATA(now).
    DELETE FROM zsfagents_lch WHERE expires_at < @now.
    code = fresh_secret( ).
    DATA(row) = VALUE zsfagents_lch( client = sy-mandt launch_code = key_of( prefix = `L` secret = code ) uname = sy-uname
      expires_at = later( code_ttl_s ) is_used = abap_false ).
    INSERT zsfagents_lch FROM @row.
    COMMIT WORK.
  ENDMETHOD.

  METHOD redeem.
    IF NOT matches( val = code regex = '[0-9a-f]{64}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Unknown launch code' http_status = 403 ).
    ENDIF.
    DATA(key) = key_of( prefix = `L` secret = code ).
    SELECT SINGLE uname, expires_at, is_used FROM zsfagents_lch WHERE launch_code = @key INTO @DATA(row).
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Unknown launch code' http_status = 403 ).
    ENDIF.
    GET TIME STAMP FIELD DATA(now).
    IF row-is_used = abap_true OR row-expires_at < now.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The launch code was already used or has expired' http_status = 410 ).
    ENDIF.
    " The conditional update is the single-use guard: of two concurrent redeems only one changes the row.
    UPDATE zsfagents_lch SET is_used = @abap_true WHERE launch_code = @key AND is_used = @abap_false.
    IF sy-dbcnt <> 1.
      ROLLBACK WORK.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The launch code was already used or has expired' http_status = 410 ).
    ENDIF.
    IF zcl_sfagents_cfg=>user_allowed( uname = row-uname ) = abap_false.
      COMMIT WORK.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The SAP user does not have the Snowflake Agents role' http_status = 403 ).
    ENDIF.
    token = fresh_secret( ).
    DATA(session) = VALUE zsfagents_lch( client = sy-mandt launch_code = key_of( prefix = `S` secret = token ) uname = row-uname
      expires_at = later( session_ttl_s ) is_used = abap_false ).
    INSERT zsfagents_lch FROM @session.
    COMMIT WORK.
  ENDMETHOD.

  METHOD user_of.
    IF NOT matches( val = token regex = '[0-9a-f]{64}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Invalid GUI session' http_status = 401 ).
    ENDIF.
    DATA(key) = key_of( prefix = `S` secret = token ).
    SELECT SINGLE uname, expires_at FROM zsfagents_lch WHERE launch_code = @key INTO @DATA(row).
    GET TIME STAMP FIELD DATA(now).
    IF sy-subrc <> 0 OR row-expires_at < now.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The GUI session has expired: start the assistant again from SAP GUI' http_status = 401 ).
    ENDIF.
    uname = row-uname.
    IF zcl_sfagents_cfg=>user_allowed( uname = uname ) = abap_false.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The SAP user does not have the Snowflake Agents role' http_status = 403 ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.
