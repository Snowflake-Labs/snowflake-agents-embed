CLASS zcl_sfa_probe DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_probe IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    out->write( |release { sy-saprl }, user { sy-uname }, client { sy-mandt }| ).

    out->write( |-- function modules| ).
    LOOP AT VALUE string_table( ( `SSF_KRN_SIGN` ) ( `SSF_KRN_ENVELOPE` ) ( `BAPI_USER_GET_DETAIL` ) ( `SAVE_TEXT` )
                                ( `BAPI_PR_CREATE` ) ( `BAPI_SALESORDER_CHANGE` ) ( `SSF_PSE_FILE_GET` ) ) INTO DATA(fm).
      SELECT SINGLE funcname FROM tfdir WHERE funcname = @fm INTO @DATA(f).
      out->write( |{ fm }: { COND string( WHEN sy-subrc = 0 THEN 'yes' ELSE 'NO' ) }| ).
    ENDLOOP.

    out->write( |-- classes and interfaces| ).
    LOOP AT VALUE string_table( ( `CL_ABAP_HMAC` ) ( `CL_ABAP_MESSAGE_DIGEST` ) ( `IF_HTTP_EXTENSION` ) ( `CL_HTTP_UTILITY` )
                                ( `CL_ABAP_RANDOM_INT` ) ( `CL_SYSTEM_UUID` ) ( `CL_ABAP_CONV_CODEPAGE` ) ( `IF_OO_ADT_CLASSRUN` ) ) INTO DATA(c).
      SELECT SINGLE clsname FROM seoclass WHERE clsname = @c INTO @DATA(k).
      out->write( |{ c }: { COND string( WHEN sy-subrc = 0 THEN 'yes' ELSE 'NO' ) }| ).
    ENDLOOP.
    SELECT clsname FROM seoclass WHERE clsname LIKE '%JWT%' OR clsname LIKE '%JOSE%' INTO TABLE @DATA(jwt) UP TO 15 ROWS.
    out->write( |JWT/JOSE classes: { concat_lines_of( table = jwt sep = `, ` ) }| ).

    out->write( |-- released RAP business objects (BDEF) and CDS views (DDLS) in TADIR| ).
    LOOP AT VALUE string_table( ( `BDEF:I_SALESORDERTP` ) ( `BDEF:I_PURCHASEREQUISITIONTP` ) ( `BDEF:I_SALESORDERITEMTP` )
                                ( `DDLS:I_SALESORDER` ) ( `DDLS:I_CUSTOMER` ) ( `DDLS:I_SUPPLIER` ) ( `DDLS:I_PRODUCT` )
                                ( `DDLS:I_JOURNALENTRY` ) ( `DDLS:I_PURCHASEREQUISITIONTP` ) ) INTO DATA(o).
      SPLIT o AT ':' INTO DATA(obj) DATA(nm).
      SELECT SINGLE obj_name FROM tadir WHERE pgmid = 'R3TR' AND object = @obj AND obj_name = @nm INTO @DATA(t).
      out->write( |{ o }: { COND string( WHEN sy-subrc = 0 THEN 'yes' ELSE 'NO' ) }| ).
    ENDLOOP.

    out->write( |-- SSF applications and existing ZSFAGENTS objects| ).
    SELECT applic FROM ssfapplic INTO TABLE @DATA(apps) UP TO 40 ROWS.
    out->write( |SSF applications: { concat_lines_of( table = apps sep = `, ` ) }| ).
    SELECT SINGLE applic FROM ssfapplic WHERE applic = 'ZSFAGT' INTO @DATA(zs).
    out->write( |ZSFAGT application: { COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'not created' ) }| ).
    SELECT SINGLE icf_name FROM icfservice WHERE icf_name = 'ZSFAGENTS' INTO @DATA(ic).
    out->write( |ICF node ZSFAGENTS: { COND string( WHEN sy-subrc = 0 THEN 'exists' ELSE 'not created' ) }| ).
  ENDMETHOD.
ENDCLASS.
