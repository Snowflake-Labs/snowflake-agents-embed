CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " Creates the signing PSE of SSF application {{APPLICATION}} once. An existing PSE is never replaced:
    " rotate by deleting it in STRUST on purpose, then run this again.
    CONSTANTS app TYPE ssfappl VALUE '{{APPLICATION}}'.
    TRY.
        DATA(probe) = NEW cl_abap_pse( iv_context = 'SSFA' iv_application = app iv_load_from_db = abap_true ).
        out->write( |PSE of { app } exists (left unchanged)| ).
        RETURN.
      CATCH cx_root.
        " not there yet: create it
    ENDTRY.
    TRY.
        DATA(subject) = |CN={ app }, OU=Snowflake Agents, O=sfagents|.
        DATA(pse) = NEW cl_abap_pse( iv_subject = subject iv_algorithm = 'R' iv_key_length = 2048 ).
        pse->create_key_pair( iv_subject = subject iv_algorithm = 'R' iv_key_length = 2048 ).
        pse->save( iv_context = 'SSFA' iv_application = app iv_generate_application = abap_true iv_description = 'Snowflake Agents JWT signing' ).
        out->write( |PSE of { app } created| ).
      CATCH cx_root INTO DATA(err).
        out->write( |PSE of { app } could not be created: { err->get_text( ) }| ).
    ENDTRY.
  ENDMETHOD.
ENDCLASS.
