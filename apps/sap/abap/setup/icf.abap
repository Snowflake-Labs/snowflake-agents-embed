CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    CONSTANTS root TYPE icfparguid VALUE '0000000000000000000000000'.
    CONSTANTS package TYPE devclass VALUE '{{PACKAGE}}'.
    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'SAP' AND icfparguid = @root INTO @DATA(sap).
    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'BC' AND icfparguid = @sap INTO @DATA(bc).
    IF bc IS INITIAL.
      out->write( 'ERROR: /sap/bc was not found' ).
      RETURN.
    ENDIF.
    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'ZSFAGENTS' AND icfparguid = @bc INTO @DATA(existing).
    IF sy-subrc = 0.
      out->write( 'ICF node /sap/bc/zsfagents exists' ).
      RETURN.
    ENDIF.
    DATA(tree) = NEW cl_icf_tree( ).
    DATA guid TYPE icfnodguid.
    tree->if_icf_tree~insert_node(
      EXPORTING
        icf_name    = 'ZSFAGENTS'
        icfaltnme   = 'zsfagents'
        icfparguid  = bc
        icfdocu     = VALUE #( icf_langu = 'E' icf_docu = 'Snowflake Agents for SAP' )
        doculang    = 'E'
        icfserdesc  = VALUE #( icf_langu = 'E' )
        icfhandlst  = VALUE #( ( 'ZCL_SFAGENTS_HTTP' ) )
        icfactive   = abap_true
        package     = package
        application = 'BC-ICF'
      IMPORTING
        icfnodguid  = guid ).
    out->write( |ICF node created: { guid }| ).
  ENDMETHOD.
ENDCLASS.
