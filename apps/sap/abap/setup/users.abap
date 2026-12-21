CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
  PRIVATE SECTION.
    METHODS user
      IMPORTING name TYPE xubname password TYPE string last_name TYPE string email TYPE string profiles TYPE string_table role TYPE abap_bool
                out TYPE REF TO if_oo_adt_classrun_out.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD user.
    SELECT SINGLE bname FROM usr02 WHERE bname = @name INTO @DATA(have).
    IF sy-subrc = 0.
      out->write( |{ name } exists (left unchanged)| ).
      RETURN.
    ENDIF.
    DATA return TYPE bapiret2_t.
    CALL FUNCTION 'BAPI_USER_CREATE1'
      EXPORTING username = name
                logondata = VALUE bapilogond( ustyp = 'S' )
                password = VALUE bapipwd( bapipwd = password )
                address = VALUE bapiaddr3( firstname = 'Snowflake Agents' lastname = last_name e_mail = email )
      TABLES return = return.
    LOOP AT return INTO DATA(r) WHERE type CA 'EA'.
      out->write( |{ name }: { r-message }| ).
      RETURN.
    ENDLOOP.
    DATA assigned TYPE STANDARD TABLE OF bapiprof.
    assigned = VALUE #( FOR p IN profiles ( bapiprof = p ) ).
    CLEAR return.
    CALL FUNCTION 'BAPI_USER_PROFILES_ASSIGN'
      EXPORTING username = name
      TABLES profiles = assigned return = return.
    IF role = abap_true.
      DATA(row) = VALUE agr_users( agr_name = 'ZSFAGENTS_USER' uname = name from_dat = sy-datum to_dat = '99991231' change_dat = sy-datum ).
      INSERT agr_users FROM @row.
    ENDIF.
    COMMIT WORK.
    out->write( |{ name } created (service user{ COND string( WHEN role = abap_true THEN ', ZSFAGENTS_USER' ) })| ).
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    DATA(profiles) = VALUE string_table( ( `S_A.SYSTEM` ) ).
    user( name = 'SFA_E2E_AGT' password = `{{PW_AGENT}}` last_name = `E2E Agent` email = `sfa-e2e-agt@example.invalid` profiles = profiles role = abap_true out = out ).
    user( name = 'SFA_E2E_NOR' password = `{{PW_NOROLE}}` last_name = `E2E No Role` email = `sfa-e2e-norole@example.invalid` profiles = profiles role = abap_false out = out ).
    user( name = 'SFA_E2E_UNM' password = `{{PW_UNMAPPED}}` last_name = `E2E Unmapped` email = `sfa-e2e-unmapped@example.invalid` profiles = profiles role = abap_true out = out ).
  ENDMETHOD.
ENDCLASS.
