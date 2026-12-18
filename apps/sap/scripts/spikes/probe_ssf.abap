CLASS zcl_sfa_probe2 DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_probe2 IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    out->write( |-- SSF_KRN_SIGN interface| ).
    SELECT parameter, paramtype, structure FROM fupararef WHERE funcname = 'SSF_KRN_SIGN'
      ORDER BY paramtype, pposition INTO TABLE @DATA(params).
    LOOP AT params INTO DATA(p).
      out->write( |{ p-paramtype } { p-parameter } { p-structure }| ).
    ENDLOOP.
    out->write( |-- SSFAPPLIC row for DFAULT and S2SVP| ).
    SELECT * FROM ssfapplic WHERE applic IN ( 'DFAULT', 'S2SVP', 'OA2CJC' ) INTO TABLE @DATA(rows).
    LOOP AT rows ASSIGNING FIELD-SYMBOL(<r>).
      DATA(line) = ||.
      DO.
        ASSIGN COMPONENT sy-index OF STRUCTURE <r> TO FIELD-SYMBOL(<c>).
        IF sy-subrc <> 0. EXIT. ENDIF.
        line = line && |{ <c> };|.
      ENDDO.
      out->write( line ).
    ENDLOOP.
    out->write( |-- SSFAPPLIC columns| ).
    DATA(td) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_name( 'SSFAPPLIC' ) ).
    out->write( concat_lines_of( table = VALUE string_table( FOR c IN td->components ( CONV string( c-name ) ) ) sep = `, ` ) ).
  ENDMETHOD.
ENDCLASS.
