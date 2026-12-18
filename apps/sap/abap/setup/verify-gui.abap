CLASS zcl_sfa_verify DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
  PRIVATE SECTION.
    METHODS check IMPORTING name TYPE string ok TYPE abap_bool out TYPE REF TO if_oo_adt_classrun_out.
ENDCLASS.

CLASS zcl_sfa_verify IMPLEMENTATION.
  METHOD check.
    out->write( |{ COND string( WHEN ok = abap_true THEN 'PASS' ELSE 'FAIL' ) } { name }| ).
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    " ABAP-side checks of the SAP GUI launch flow, run as the deploy user (which holds ZSFAGENTS_USER). Changes only
    " ZSFAGENTS_LCH / ZSFAGENTS_LOG rows it creates itself.
    DATA status TYPE i.
    TRY.
        DATA(code) = zcl_sfagents_launch=>create( ).
        DATA(token) = zcl_sfagents_launch=>redeem( code ).
        check( name = 'a fresh code redeems to a session token' ok = xsdbool( strlen( token ) = 64 ) out = out ).
        check( name = 'the session token maps back to the issuing user' ok = xsdbool( zcl_sfagents_launch=>user_of( token ) = sy-uname ) out = out ).
      CATCH zcx_sfagents INTO DATA(e1).
        check( name = |redeem failed: { e1->detail }| ok = abap_false out = out ).
    ENDTRY.

    TRY.
        zcl_sfagents_launch=>redeem( code ).
        check( name = 'a second redeem is refused' ok = abap_false out = out ).
      CATCH zcx_sfagents INTO DATA(e2).
        check( name = |a second redeem is refused (HTTP { e2->http_status })| ok = xsdbool( e2->http_status = 410 ) out = out ).
    ENDTRY.

    TRY.
        zcl_sfagents_launch=>redeem( |{ repeat( val = `a` occ = 64 ) }| ).
        check( name = 'an unknown code is refused' ok = abap_false out = out ).
      CATCH zcx_sfagents INTO DATA(e3).
        check( name = |an unknown code is refused (HTTP { e3->http_status })| ok = xsdbool( e3->http_status = 403 ) out = out ).
    ENDTRY.

    TRY.
        zcl_sfagents_launch=>user_of( |{ repeat( val = `b` occ = 64 ) }| ).
        check( name = 'an unknown session is refused' ok = abap_false out = out ).
      CATCH zcx_sfagents INTO DATA(e4).
        check( name = |an unknown session is refused (HTTP { e4->http_status })| ok = xsdbool( e4->http_status = 401 ) out = out ).
    ENDTRY.

    " An expired code: age a fresh one by hand.
    TRY.
        DATA(old) = zcl_sfagents_launch=>create( ).
        cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = old IMPORTING ef_hashstring = DATA(hash) ).
        DATA(key) = CONV zsfagents_lch-launch_code( |L{ substring( val = to_lower( hash ) len = 63 ) }| ).
        UPDATE zsfagents_lch SET expires_at = '20200101000000' WHERE launch_code = @key.
        COMMIT WORK.
        zcl_sfagents_launch=>redeem( old ).
        check( name = 'an expired code is refused' ok = abap_false out = out ).
      CATCH zcx_sfagents INTO DATA(e5).
        check( name = |an expired code is refused (HTTP { e5->http_status })| ok = xsdbool( e5->http_status = 410 ) out = out ).
    ENDTRY.

    " Events run in this session; answers come back through the mailbox, once.
    DATA open_url TYPE string.
    DATA(id1) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'jwt' id = id1 data = '{}' IMPORTING open_url = open_url ).
    TRY.
        DATA(answer) = zcl_sfagents_gui_events=>take( uname = sy-uname id = id1 ).
        check( name = 'jwt event returns a signed token' ok = xsdbool( answer CS '"ok":true' AND answer CS '"token":"eyJ' ) out = out ).
        zcl_sfagents_gui_events=>take( uname = sy-uname id = id1 ).
        check( name = 'the mailbox answers once' ok = abap_false out = out ).
      CATCH zcx_sfagents INTO DATA(e6).
        check( name = |the mailbox answers once (HTTP { e6->http_status })| ok = xsdbool( e6->http_status = 404 ) out = out ).
    ENDTRY.

    DATA(id2) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'context' id = id2 data = '{"semanticObject":"SalesOrder","key":"3974"}' IMPORTING open_url = open_url ).
    TRY.
        answer = zcl_sfagents_gui_events=>take( uname = sy-uname id = id2 ).
        check( name = 'context event reads the order under the user''s authorizations' ok = xsdbool( answer CS '"ok":true' AND answer CS '3974' ) out = out ).
      CATCH zcx_sfagents INTO DATA(e7).
        check( name = |context event answered: { e7->detail }| ok = abap_false out = out ).
    ENDTRY.

    " Writes stay default-deny and replay-guarded in the GUI path too.
    DATA(id3) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
    DATA(note) = CONV string( '{"action":"addNote","semanticObject":"SalesOrder","key":"3974","text":"gui check"}' ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'action' id = id3 data = note IMPORTING open_url = open_url ).
    answer = zcl_sfagents_gui_events=>take( uname = sy-uname id = id3 ).
    DATA(writes_off) = xsdbool( answer CS '"ok":false' AND answer CS '403' ).
    check( name = 'addNote is refused while it is not enabled' ok = writes_off out = out ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'action' id = id3 data = note IMPORTING open_url = open_url ).
    answer = zcl_sfagents_gui_events=>take( uname = sy-uname id = id3 ).
    check( name = 'the same request id is refused as a replay' ok = xsdbool( answer CS '"ok":false' AND answer CS '409' ) out = out ).

    DATA(id4) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'action' id = id4 data = '{"action":"openUrl","url":"http://insecure.example"}' IMPORTING open_url = open_url ).
    answer = zcl_sfagents_gui_events=>take( uname = sy-uname id = id4 ).
    check( name = 'openUrl refuses a non-https link and opens nothing' ok = xsdbool( answer CS '"ok":false' AND open_url IS INITIAL ) out = out ).

    DATA(id5) = to_lower( cl_system_uuid=>create_uuid_c32_static( ) ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = 'action' id = id5 data = '{"action":"openUrl","url":"https://help.sap.com/x"}' IMPORTING open_url = open_url ).
    answer = zcl_sfagents_gui_events=>take( uname = sy-uname id = id5 ).
    check( name = 'openUrl hands an https link to the front end' ok = xsdbool( answer CS '"ok":true' AND open_url = 'https://help.sap.com/x' ) out = out ).
  ENDMETHOD.
ENDCLASS.
