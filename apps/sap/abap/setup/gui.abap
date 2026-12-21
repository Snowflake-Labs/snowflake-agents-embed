CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " The anonymous ICF node /sap/bc/zsfagents_gui for the SAP GUI browser control, and the service user it runs as.
    " The user (type S, no profile) needs no authorizations beyond Z tables, which ZCL_SFAGENTS_GUI_HTTP reads without a check.
    CONSTANTS root TYPE icfparguid VALUE '0000000000000000000000000'.
    CONSTANTS package TYPE devclass VALUE '{{PACKAGE}}'.
    CONSTANTS svc TYPE xubname VALUE '{{SERVICE_USER}}'.

    " The password is generated per run by deploy-abap.sh and lives only in the node's logon data (rotated on every run).
    DATA return TYPE bapiret2_t.
    SELECT SINGLE bname FROM usr02 WHERE bname = @svc INTO @DATA(have).
    IF sy-subrc <> 0.
      CALL FUNCTION 'BAPI_USER_CREATE1'
        EXPORTING username = svc
                  logondata = VALUE bapilogond( ustyp = 'S' )
                  password = VALUE bapipwd( bapipwd = `{{SERVICE_PASSWORD}}` )
                  address = VALUE bapiaddr3( firstname = 'Snowflake Agents' lastname = 'GUI service' )
        TABLES return = return.
    ELSE.
      CALL FUNCTION 'BAPI_USER_CHANGE'
        EXPORTING username = svc password = VALUE bapipwd( bapipwd = `{{SERVICE_PASSWORD}}` ) passwordx = VALUE bapipwdx( bapipwd = abap_true )
        TABLES return = return.
    ENDIF.
    LOOP AT return INTO DATA(r) WHERE type CA 'EA'.
      out->write( |{ svc }: { r-message }| ).
      RETURN.
    ENDLOOP.
    COMMIT WORK.
    out->write( |{ svc } ready (service user, no profile)| ).

    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'SAP' AND icfparguid = @root INTO @DATA(sap).
    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'BC' AND icfparguid = @sap INTO @DATA(bc).
    IF bc IS INITIAL.
      out->write( 'ERROR: /sap/bc was not found' ).
      RETURN.
    ENDIF.
    SELECT SINGLE icfnodguid FROM icfservice WHERE icf_name = 'ZSFAGENTS_GUI' AND icfparguid = @bc INTO @DATA(guid).
    IF sy-subrc <> 0.
      DATA(tree) = NEW cl_icf_tree( ).
      tree->if_icf_tree~insert_node(
        EXPORTING
          icf_name    = 'ZSFAGENTS_GUI'
          icfaltnme   = 'zsfagents_gui'
          icfparguid  = bc
          icfdocu     = VALUE #( icf_langu = 'E' icf_docu = 'Snowflake Agents for SAP GUI (anonymous, launch-code gated)' )
          doculang    = 'E'
          icfserdesc  = VALUE #( icf_langu = 'E' )
          icfhandlst  = VALUE #( ( 'ZCL_SFAGENTS_GUI_HTTP' ) )
          icfactive   = abap_true
          package     = package
          application = 'BC-ICF'
        IMPORTING
          icfnodguid  = guid ).
      out->write( |ICF node /sap/bc/zsfagents_gui created: { guid }| ).
    ENDIF.
    NEW cl_icf_tree( )->set_logon_data( EXPORTING nodeguid = guid url = `/sap/bc/zsfagents_gui` hostname = 'DEFAULT_HOST' icf_mandt = sy-mandt
      icf_user = svc icf_passwd = `{{SERVICE_PASSWORD}}` icf_langu = 'E' icf_obligate_user = 'X' EXCEPTIONS OTHERS = 1 ).
    IF sy-subrc = 0.
      COMMIT WORK.
      out->write( |Anonymous logon of /sap/bc/zsfagents_gui set to { svc }| ).
    ELSE.
      out->write( 'Logon data could not be set: set the user in SICF (Logon Data tab) by hand' ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.
