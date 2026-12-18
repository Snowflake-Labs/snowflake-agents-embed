CLASS zcl_sfa_probe5 DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_probe5 IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    LOOP AT VALUE string_table( ( `CL_ABAP_PSE` ) ( `CL_ABAP_PSE_APPLICATION` ) ) INTO DATA(cls).
      DATA(cd) = CAST cl_abap_classdescr( cl_abap_typedescr=>describe_by_name( CONV #( cls ) ) ).
      out->write( |== { cls }| ).
      LOOP AT cd->methods INTO DATA(m) WHERE visibility = 'U' AND ( name CP 'CREATE*' OR name CP 'SAVE*' OR name CP 'GET_OWN*' OR name CP 'GET_PSE*'
                                                OR name = 'CONSTRUCTOR' OR name = 'DELETE' OR name CP 'GET_APPS*' OR name CP 'PREPARE*' OR name = 'IS_VALID'
                                                OR name CP 'GET_*' OR name CP 'SET_*' OR name CP 'DELETE*' OR name CP 'EXIST*' ).
        DATA(sig) = ||.
        LOOP AT m-parameters INTO DATA(p).
          DATA(kind) = SWITCH string( p-parm_kind WHEN 'I' THEN 'IN' WHEN 'E' THEN 'OUT' WHEN 'C' THEN 'CHG' WHEN 'R' THEN 'RET' ).
          DATA(tn) = ||.
          TRY.
              DATA(td) = cd->get_method_parameter_type( p_method_name = m-name p_parameter_name = p-name ).
              tn = COND #( WHEN td->is_ddic_type( ) = abap_true THEN td->get_relative_name( ) ELSE td->absolute_name ).
            CATCH cx_root.
          ENDTRY.
          sig = sig && | { kind }:{ p-name }({ tn }){ COND string( WHEN p-is_optional = abap_true THEN '?' ) }|.
        ENDLOOP.
        out->write( |{ m-name }{ COND string( WHEN m-is_class = abap_true THEN ' [static]' ) }:{ sig }| ).
      ENDLOOP.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
