CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " Transaction ZSFAGENTS_GUI for the report of the same name. A transaction is not an ADT object, so it is created here.
    SELECT SINGLE tcode FROM tstc WHERE tcode = 'ZSFAGENTS_GUI' INTO @DATA(have).
    IF sy-subrc = 0.
      out->write( 'Transaction ZSFAGENTS_GUI exists (left unchanged)' ).
      RETURN.
    ENDIF.
    CALL FUNCTION 'RPY_TRANSACTION_INSERT'
      EXPORTING transaction = 'ZSFAGENTS_GUI' program = 'ZSFAGENTS_GUI' dynpro = '1000' language = 'E' development_class = '{{PACKAGE}}'
                transaction_type = 'R' shorttext = 'Snowflake Agents (SAP GUI)'
      EXCEPTIONS OTHERS = 1.
    IF sy-subrc = 0.
      out->write( 'Transaction ZSFAGENTS_GUI created' ).
    ELSE.
      out->write( |Transaction could not be created (rc { sy-subrc }): create it in SE93 as a report transaction for ZSFAGENTS_GUI| ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.
