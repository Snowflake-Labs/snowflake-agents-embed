CLASS zcl_sfa_setup DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
  PRIVATE SECTION.
    METHODS role IMPORTING name TYPE agr_name text TYPE string out TYPE REF TO if_oo_adt_classrun_out.
    METHODS assign IMPORTING name TYPE agr_name uname TYPE xubname out TYPE REF TO if_oo_adt_classrun_out.
ENDCLASS.

CLASS zcl_sfa_setup IMPLEMENTATION.
  METHOD role.
    SELECT SINGLE agr_name FROM agr_define WHERE agr_name = @name INTO @DATA(found).
    IF sy-subrc = 0.
      out->write( |role { name } exists| ).
      RETURN.
    ENDIF.
    DATA(def) = VALUE agr_define( agr_name = name create_usr = sy-uname create_dat = sy-datum create_tim = sy-uzeit ).
    INSERT agr_define FROM @def.
    DATA(txt) = VALUE agr_texts( agr_name = name spras = 'E' line = 0 text = text ).
    INSERT agr_texts FROM @txt.
    out->write( |role { name } created| ).
  ENDMETHOD.

  METHOD assign.
    IF uname IS INITIAL.
      RETURN.
    ENDIF.
    SELECT SINGLE uname FROM agr_users WHERE agr_name = @name AND uname = @uname INTO @DATA(found).
    IF sy-subrc = 0.
      out->write( |{ uname } already has { name }| ).
      RETURN.
    ENDIF.
    DATA(row) = VALUE agr_users( agr_name = name uname = uname from_dat = sy-datum to_dat = '99991231' change_dat = sy-datum ).
    INSERT agr_users FROM @row.
    out->write( |{ uname } assigned { name }| ).
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    role( name = 'ZSFAGENTS_USER' text = `Snowflake Agents: use the assistant` out = out ).
    role( name = 'ZSFAGENTS_ADMIN' text = `Snowflake Agents: administer the assistant` out = out ).
    assign( name = 'ZSFAGENTS_USER' uname = CONV #( '{{USERS}}' ) out = out ).
    assign( name = 'ZSFAGENTS_ADMIN' uname = CONV #( '{{ADMINS}}' ) out = out ).
    DATA cfg TYPE STANDARD TABLE OF zsfagents_cfg WITH EMPTY KEY.
    cfg = VALUE #(
      ( cfg_name = 'AUDIENCE' cfg_value = '{{AUDIENCE}}' )
      ( cfg_name = 'EDGE_ORIGIN' cfg_value = '{{EDGE_ORIGIN}}' )
      ( cfg_name = 'GUI_BASE_URL' cfg_value = '{{GUI_BASE_URL}}' )
      ( cfg_name = 'SIGN_APPLICATION' cfg_value = 'ZSFAGT' )
      ( cfg_name = 'TTL_S' cfg_value = '120' )
      ( cfg_name = 'WRITEBACK_ENABLED' cfg_value = '{{WRITEBACK}}' )
      ( cfg_name = 'WRITEBACK_KINDS' cfg_value = '{{KINDS}}' )
      ( cfg_name = 'UPDATABLE_FIELDS' cfg_value = '{{UPDATABLE}}' )
      ( cfg_name = 'CREATE_OBJECTS' cfg_value = '{{CREATABLE}}' ) ).
    LOOP AT cfg ASSIGNING FIELD-SYMBOL(<c>).
      SELECT SINGLE cfg_name FROM zsfagents_cfg WHERE cfg_name = @<c>-cfg_name INTO @DATA(have).
      IF sy-subrc <> 0.
        <c>-client = sy-mandt.
        INSERT zsfagents_cfg FROM @<c>.
        out->write( |config { <c>-cfg_name } set| ).
      ELSE.
        out->write( |config { <c>-cfg_name } kept| ).
      ENDIF.
    ENDLOOP.

    DATA ctx TYPE STANDARD TABLE OF zsfagents_ctx WITH EMPTY KEY.
    ctx = VALUE #(
      ( semantic_object = 'SalesOrder' cds_view = 'I_SalesOrder' key_field = 'SalesOrder' display_field = 'SalesOrder'
        field_list = 'SoldToParty,PurchaseOrderByCustomer,TotalNetAmount,TransactionCurrency,OverallSDProcessStatus,CreationDate,SalesOrderType' )
      ( semantic_object = 'Customer' cds_view = 'I_Customer' key_field = 'Customer' display_field = 'CustomerName'
        field_list = 'CustomerName,Country,CityName,CustomerAccountGroup' )
      ( semantic_object = 'Supplier' cds_view = 'I_Supplier' key_field = 'Supplier' display_field = 'SupplierName'
        field_list = 'SupplierName,Country,CityName,SupplierAccountGroup' )
      ( semantic_object = 'Product' cds_view = 'I_Product' key_field = 'Product' display_field = 'Product'
        field_list = 'ProductType,ProductGroup,BaseUnit,GrossWeight,WeightUnit' ) ).
    LOOP AT ctx ASSIGNING FIELD-SYMBOL(<x>).
      SELECT SINGLE semantic_object FROM zsfagents_ctx WHERE semantic_object = @<x>-semantic_object INTO @DATA(known).
      IF sy-subrc <> 0.
        <x>-client = sy-mandt.
        INSERT zsfagents_ctx FROM @<x>.
        out->write( |context { <x>-semantic_object } allowed| ).
      ELSE.
        out->write( |context { <x>-semantic_object } kept| ).
      ENDIF.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
