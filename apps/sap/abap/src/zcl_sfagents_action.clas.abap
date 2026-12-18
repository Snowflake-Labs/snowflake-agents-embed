CLASS zcl_sfagents_action DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES:
      BEGIN OF ty_requisition,
        material      TYPE string,
        plant         TYPE string,
        quantity      TYPE string,
        unit          TYPE string,
        short_text    TYPE string,
        delivery_date TYPE string,
      END OF ty_requisition,
      BEGIN OF ty_request,
        action          TYPE string,
        semantic_object TYPE string,
        key             TYPE string,
        text            TYPE string,
        field           TYPE string,
        value           TYPE string,
        object          TYPE string,
        parent_object   TYPE string,
        parent_key      TYPE string,
        fields          TYPE ty_requisition,
      END OF ty_request,
      BEGIN OF ty_result,
        summary TYPE string,
      END OF ty_result.

    "! Run one confirmed write under the caller's own authorizations. Layer 2 of the default-deny chain: the kind, the
    "! field or the object must be allowed in ZSFAGENTS_CFG. Every attempt is logged; a repeated request id is refused.
    CLASS-METHODS execute
      IMPORTING body TYPE string request_id TYPE string
      RETURNING VALUE(summary) TYPE string
      RAISING zcx_sfagents.

  PRIVATE SECTION.
    CLASS-METHODS parse IMPORTING body TYPE string RETURNING VALUE(request) TYPE ty_request RAISING zcx_sfagents.
    CLASS-METHODS log
      IMPORTING request_id TYPE string kind TYPE string object TYPE string objkey TYPE string state TYPE string message TYPE string.
    CLASS-METHODS claim IMPORTING request_id TYPE string kind TYPE string RAISING zcx_sfagents.
    CLASS-METHODS allowed IMPORTING kind TYPE string RAISING zcx_sfagents.
    CLASS-METHODS pad_order IMPORTING key TYPE string RETURNING VALUE(order) TYPE vbeln_va RAISING zcx_sfagents.
    CLASS-METHODS add_note IMPORTING request TYPE ty_request RETURNING VALUE(summary) TYPE string RAISING zcx_sfagents.
    CLASS-METHODS update_field IMPORTING request TYPE ty_request RETURNING VALUE(summary) TYPE string RAISING zcx_sfagents.
    CLASS-METHODS create_draft IMPORTING request TYPE ty_request RETURNING VALUE(summary) TYPE string RAISING zcx_sfagents.
ENDCLASS.

CLASS zcl_sfagents_action IMPLEMENTATION.
  METHOD parse.
    TRY.
        /ui2/cl_json=>deserialize( EXPORTING json = body pretty_name = /ui2/cl_json=>pretty_mode-camel_case CHANGING data = request ).
      CATCH cx_root.
        RAISE EXCEPTION NEW zcx_sfagents( detail = 'The action is not valid JSON' http_status = 400 ).
    ENDTRY.
  ENDMETHOD.

  METHOD log.
    cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = |{ sy-uname }:{ request_id }:{ state }| IMPORTING ef_hashstring = DATA(hash) ).
    GET TIME STAMP FIELD DATA(now).
    DATA(row) = VALUE zsfagents_log( client = sy-mandt log_id = substring( val = to_lower( hash ) len = 32 ) created_at = now uname = sy-uname
      action_kind = kind obj_name = object objkey = objkey state = state message = message ).
    INSERT zsfagents_log FROM @row.
  ENDMETHOD.

  METHOD claim.
    " The request id is the replay guard: the first call keeps the row, a repeat finds it.
    IF request_id IS INITIAL OR NOT matches( val = request_id regex = '[A-Za-z0-9\-]{8,64}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'A request id (X-SfAgents-Request) is required' http_status = 400 ).
    ENDIF.
    cl_abap_message_digest=>calculate_hash_for_char( EXPORTING if_algorithm = 'SHA256' if_data = |{ sy-uname }:{ request_id }:claim| IMPORTING ef_hashstring = DATA(hash) ).
    GET TIME STAMP FIELD DATA(now).
    DATA(row) = VALUE zsfagents_log( client = sy-mandt log_id = substring( val = to_lower( hash ) len = 32 ) created_at = now uname = sy-uname
      action_kind = kind state = 'CLAIMED' ).
    INSERT zsfagents_log FROM @row.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'This request was already processed' http_status = 409 ).
    ENDIF.
  ENDMETHOD.

  METHOD allowed.
    IF zcl_sfagents_cfg=>flag( 'WRITEBACK_ENABLED' ) = abap_false.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Write-back is turned off on this SAP system' http_status = 403 ).
    ENDIF.
    DATA(kinds) = zcl_sfagents_cfg=>list( 'WRITEBACK_KINDS' ).
    IF NOT line_exists( kinds[ table_line = kind ] ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = |{ kind } is not enabled on this SAP system| http_status = 403 ).
    ENDIF.
  ENDMETHOD.

  METHOD pad_order.
    IF NOT matches( val = key regex = '[0-9]{1,10}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The sales order number must be numeric' http_status = 400 ).
    ENDIF.
    order = |{ key ALPHA = IN WIDTH = 10 }|.
  ENDMETHOD.

  METHOD add_note.
    IF request-semantic_object <> 'SalesOrder'.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |Notes are supported on SalesOrder, not { request-semantic_object }| http_status = 400 ).
    ENDIF.
    IF request-text IS INITIAL OR strlen( request-text ) > 4000.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The note must be 1 to 4000 characters' http_status = 400 ).
    ENDIF.
    DATA(order) = pad_order( request-key ).
    SELECT SINGLE vkorg, vtweg, spart FROM vbak WHERE vbeln = @order INTO @DATA(org).
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'No such sales order' http_status = 404 ).
    ENDIF.
    AUTHORITY-CHECK OBJECT 'V_VBAK_VKO' ID 'VKORG' FIELD org-vkorg ID 'VTWEG' FIELD org-vtweg ID 'SPART' FIELD org-spart ID 'ACTVT' FIELD '02'.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'You are not authorized to change this sales order' http_status = 403 ).
    ENDIF.

    DATA header TYPE thead.
    header = VALUE #( tdobject = 'VBBK' tdname = order tdid = '0001' tdspras = sy-langu ).
    DATA text_lines TYPE STANDARD TABLE OF tline WITH EMPTY KEY.
    CALL FUNCTION 'READ_TEXT'
      EXPORTING id = header-tdid language = header-tdspras name = header-tdname object = header-tdobject
      TABLES lines = text_lines
      EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      CLEAR text_lines.
    ENDIF.
    DATA(date) = |{ sy-datum DATE = ISO }|.
    DATA(stamped) = |[Snowflake Agents { date } { sy-uname }] { replace( val = request-text sub = cl_abap_char_utilities=>newline with = ` ` occ = 0 ) }|.
    DATA(pos) = 0.
    WHILE pos < strlen( stamped ).
      APPEND VALUE tline( tdformat = '*' tdline = substring( val = stamped off = pos len = nmin( val1 = 132 val2 = strlen( stamped ) - pos ) ) ) TO text_lines.
      pos = pos + 132.
    ENDWHILE.
    CALL FUNCTION 'SAVE_TEXT'
      EXPORTING header = header savemode_direct = abap_true
      TABLES lines = text_lines
      EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The note could not be saved' http_status = 500 ).
    ENDIF.
    COMMIT WORK.
    summary = |Note added to SalesOrder { request-key }|.
  ENDMETHOD.

  METHOD update_field.
    IF request-semantic_object <> 'SalesOrder'.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |Updates are supported on SalesOrder, not { request-semantic_object }| http_status = 400 ).
    ENDIF.
    DATA(updatable) = zcl_sfagents_cfg=>list( 'UPDATABLE_FIELDS' ).
    DATA(qualified) = |{ request-semantic_object }.{ request-field }|.
    " Admins store the CDS field (PurchaseOrderByCustomer) or a qualified name (SalesOrder.PurchaseOrderByCustomer).
    IF NOT line_exists( updatable[ table_line = request-field ] ) AND NOT line_exists( updatable[ table_line = qualified ] ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = |{ request-field } can't be changed on this SAP system| http_status = 403 ).
    ENDIF.
    IF strlen( request-value ) > 35.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The value is too long' http_status = 400 ).
    ENDIF.
    DATA(order) = pad_order( request-key ).
    IF request-field <> 'PurchaseOrderByCustomer'.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |{ request-field } is not a supported field| http_status = 400 ).
    ENDIF.
    MODIFY ENTITIES OF i_salesordertp
      ENTITY salesorder UPDATE FIELDS ( purchaseorderbycustomer )
      WITH VALUE #( ( salesorder = order purchaseorderbycustomer = CONV #( request-value ) ) )
      FAILED DATA(failed) REPORTED DATA(reported).
    IF failed-salesorder IS NOT INITIAL.
      DATA(why) = ``.
      LOOP AT reported-salesorder INTO DATA(rep).
        TRY.
            why = | ({ rep-%msg->if_message~get_text( ) })|.
          CATCH cx_root.
            CLEAR why.
        ENDTRY.
        EXIT.
      ENDLOOP.
      ROLLBACK ENTITIES.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |SAP refused the change{ why }| http_status = 403 ).
    ENDIF.
    COMMIT ENTITIES RESPONSE OF i_salesordertp FAILED DATA(commit_failed) REPORTED DATA(commit_reported).
    IF commit_failed-salesorder IS NOT INITIAL.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'SAP could not save the change' http_status = 500 ).
    ENDIF.
    summary = |Set { request-field } to { request-value } on SalesOrder { request-key }|.
  ENDMETHOD.

  METHOD create_draft.
    DATA(creatable) = zcl_sfagents_cfg=>list( 'CREATE_OBJECTS' ).
    IF request-object <> 'PurchaseRequisition' OR NOT line_exists( creatable[ table_line = request-object ] ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = |{ request-object } can't be created on this SAP system| http_status = 403 ).
    ENDIF.
    DATA(f) = request-fields.
    IF f-material IS INITIAL OR f-plant IS INITIAL OR f-quantity IS INITIAL.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Material, Plant and Quantity are required' http_status = 400 ).
    ENDIF.
    IF NOT matches( val = f-quantity regex = '[0-9]{1,10}(\.[0-9]{1,3})?' ) OR NOT matches( val = f-plant regex = '[A-Za-z0-9]{1,4}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Plant or Quantity is not valid' http_status = 400 ).
    ENDIF.
    DATA(material) = CONV matnr( |{ f-material ALPHA = IN }| ).
    MODIFY ENTITIES OF i_purchaserequisitiontp
      ENTITY purchaserequisition CREATE FIELDS ( purchaserequisitiontype )
        WITH VALUE #( ( %cid = 'PR' purchaserequisitiontype = 'NB' ) )
      ENTITY purchaserequisition CREATE BY \_purchaserequisitionitem FIELDS ( material plant requestedquantity purchaserequisitionitemtext )
        WITH VALUE #( ( %cid_ref = 'PR'
          %target = VALUE #( ( %cid = 'ITEM' material = material plant = CONV #( f-plant )
            requestedquantity = CONV #( f-quantity ) purchaserequisitionitemtext = CONV #( f-short_text ) ) ) ) )
      FAILED DATA(failed) REPORTED DATA(reported) MAPPED DATA(mapped).
    IF failed IS NOT INITIAL.
      ROLLBACK ENTITIES.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'SAP refused the draft (check material, plant and your authorizations)' http_status = 403 ).
    ENDIF.
    DATA(number) = ``.
    COMMIT ENTITIES BEGIN RESPONSE OF i_purchaserequisitiontp FAILED DATA(commit_failed) REPORTED DATA(commit_reported).
    " The number is assigned during the save; the key conversion is only allowed inside this block.
    IF commit_failed IS INITIAL.
      LOOP AT mapped-purchaserequisition INTO DATA(created).
        CONVERT KEY OF i_purchaserequisitiontp FROM created-%pid TO DATA(real_key).
        number = CONV string( real_key-purchaserequisition ).
      ENDLOOP.
    ENDIF.
    COMMIT ENTITIES END.
    IF commit_failed IS NOT INITIAL.
      DATA(cwhy) = ``.
      TRY.
          LOOP AT commit_reported-purchaserequisition INTO DATA(cr).
            cwhy = | ({ cr-%msg->if_message~get_text( ) })|.
            EXIT.
          ENDLOOP.
          IF cwhy IS INITIAL.
            LOOP AT commit_reported-purchaserequisitionitem INTO DATA(ci).
              cwhy = | ({ ci-%msg->if_message~get_text( ) })|.
              EXIT.
            ENDLOOP.
          ENDIF.
        CATCH cx_root.
          CLEAR cwhy.
      ENDTRY.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |SAP could not save the purchase requisition{ cwhy }| http_status = 500 ).
    ENDIF.
    summary = |Created PurchaseRequisition { number } for { f-material } x { f-quantity }, for review in SAP|.
  ENDMETHOD.

  METHOD execute.
    DATA(request) = parse( body ).
    DATA(kind) = request-action.
    IF kind <> 'addNote' AND kind <> 'updateField' AND kind <> 'createDraft'.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |{ kind } is not a write handled by SAP| http_status = 400 ).
    ENDIF.
    claim( request_id = request_id kind = kind ).
    allowed( kind ).
    DATA(object) = COND string( WHEN kind = 'createDraft' THEN request-object ELSE request-semantic_object ).
    DATA(objkey) = COND string( WHEN kind = 'createDraft' THEN request-parent_key ELSE request-key ).
    TRY.
        summary = SWITCH #( kind
          WHEN 'addNote' THEN add_note( request )
          WHEN 'updateField' THEN update_field( request )
          ELSE create_draft( request ) ).
        log( request_id = request_id kind = kind object = object objkey = objkey state = 'OK' message = summary ).
      CATCH zcx_sfagents INTO DATA(err).
        log( request_id = request_id kind = kind object = object objkey = objkey state = 'REFUSED' message = err->detail ).
        RAISE EXCEPTION err.
    ENDTRY.
  ENDMETHOD.
ENDCLASS.
