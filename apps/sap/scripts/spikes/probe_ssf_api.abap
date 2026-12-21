CLASS zcl_sfa_probe4 DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_probe4 IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    SELECT clsname FROM seoclass WHERE clsname LIKE 'CL_OA2C_JWT%' OR clsname LIKE 'CL_ABAP_PSE%' OR clsname LIKE 'CL_SEC_SSF%'
      INTO TABLE @DATA(cls).
    out->write( |classes: { concat_lines_of( table = cls sep = `, ` ) }| ).
    SELECT cmpname, cmptype FROM seocompo WHERE clsname = 'CL_ABAP_PSE' AND cmptype = 1 INTO TABLE @DATA(m).
    out->write( |CL_ABAP_PSE methods: { concat_lines_of( table = VALUE string_table( FOR x IN m ( CONV string( x-cmpname ) ) ) sep = `, ` ) }| ).
    SELECT parameter, paramtype, structure FROM fupararef WHERE funcname = 'SSF_GET_PARAMETER' ORDER BY paramtype, pposition INTO TABLE @DATA(p).
    LOOP AT p INTO DATA(r).
      out->write( |SSF_GET_PARAMETER { r-paramtype } { r-parameter } { r-structure }| ).
    ENDLOOP.
    SELECT clsname, cmpname FROM seocompo WHERE clsname LIKE 'CL_OA2C_JWT%' AND cmptype = 1 INTO TABLE @DATA(jm).
    LOOP AT jm INTO DATA(j).
      out->write( |{ j-clsname }=>{ j-cmpname }| ).
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
