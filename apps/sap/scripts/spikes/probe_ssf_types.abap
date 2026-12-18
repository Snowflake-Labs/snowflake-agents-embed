CLASS zcl_sfa_probe3 DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_probe3 IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    LOOP AT VALUE string_table( ( `SSFINFO` ) ( `SSFPARMS` ) ( `SSFBIN` ) ) INTO DATA(tn).
      out->write( |-- { tn }| ).
      TRY.
          DATA(sd) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_name( CONV #( tn ) ) ).
          LOOP AT sd->get_components( ) INTO DATA(c).
            DATA(dd) = ||.
            IF c-type->is_ddic_type( ) = abap_true.
              dd = CAST cl_abap_elemdescr( c-type )->get_ddic_field( )-rollname.
            ENDIF.
            out->write( |{ c-name } { dd } len { c-type->length }| ).
          ENDLOOP.
        CATCH cx_root INTO DATA(x).
          out->write( |{ tn }: { x->get_text( ) }| ).
      ENDTRY.
    ENDLOOP.
    out->write( |-- fixed values| ).
    LOOP AT VALUE string_table( ( `SSFFORMAT` ) ( `SSFTOOLKIT` ) ( `SSFHASHALG` ) ( `SSFIOSPEC` ) ) INTO DATA(dom).
      SELECT domvalue_l, ddtext FROM dd07v WHERE domname = @dom AND ddlanguage = 'E' INTO TABLE @DATA(vals).
      IF sy-subrc <> 0.
        SELECT domvalue_l FROM dd07l WHERE domname = @dom AND as4local = 'A' INTO TABLE @DATA(v2).
        out->write( |{ dom }: { concat_lines_of( table = v2 sep = `, ` ) }| ).
      ELSE.
        LOOP AT vals INTO DATA(v).
          out->write( |{ dom }: '{ v-domvalue_l }' { v-ddtext }| ).
        ENDLOOP.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
