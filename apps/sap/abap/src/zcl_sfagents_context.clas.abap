CLASS zcl_sfagents_context DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    CONSTANTS max_fields TYPE i VALUE 25.
    CONSTANTS max_value_chars TYPE i VALUE 200.

    "! The fields the allowlist (ZSFAGENTS_CTX) names for one object, read through its CDS view under the caller's own
    "! authorizations (DCL applies). Returns the JSON object the bridge sends to the SPA.
    CLASS-METHODS read
      IMPORTING semantic_object TYPE string key TYPE string
      RETURNING VALUE(json) TYPE string
      RAISING zcx_sfagents.

  PRIVATE SECTION.
    CLASS-METHODS safe_name IMPORTING name TYPE string RETURNING VALUE(ok) TYPE abap_bool.
    CLASS-METHODS quote IMPORTING text TYPE string RETURNING VALUE(quoted) TYPE string.
    CLASS-METHODS fmt IMPORTING value TYPE any RETURNING VALUE(text) TYPE string.
ENDCLASS.

CLASS zcl_sfagents_context IMPLEMENTATION.
  METHOD safe_name.
    ok = xsdbool( name IS NOT INITIAL AND strlen( name ) <= 30 AND matches( val = name regex = '[A-Za-z_][A-Za-z0-9_]*' ) ).
  ENDMETHOD.

  METHOD quote.
    quoted = |'{ replace( val = text sub = `'` with = `''` occ = 0 ) }'|.
  ENDMETHOD.

  METHOD fmt.
    DESCRIBE FIELD value TYPE DATA(kind).
    IF kind = 'D'.
      DATA(day) = CONV d( value ).
      text = |{ day DATE = ISO }|.
    ELSE.
      text = condense( |{ value }| ).
    ENDIF.
    IF strlen( text ) > max_value_chars.
      text = |{ substring( val = text len = max_value_chars - 1 ) }…|.
    ENDIF.
  ENDMETHOD.

  METHOD read.
    IF NOT matches( val = semantic_object regex = '[A-Za-z0-9_]{1,40}' ) OR NOT matches( val = key regex = '[A-Za-z0-9_.\-/ ]{1,40}' ).
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'Invalid semantic object or key' http_status = 400 ).
    ENDIF.
    SELECT SINGLE * FROM zsfagents_ctx WHERE semantic_object = @semantic_object INTO @DATA(ctx).
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |Object { semantic_object } is not enabled for context| http_status = 404 ).
    ENDIF.
    DATA(view) = CONV string( ctx-cds_view ).
    DATA(key_field) = CONV string( ctx-key_field ).
    DATA(display_field) = CONV string( ctx-display_field ).
    DATA fields TYPE string_table.
    SPLIT ctx-field_list AT ',' INTO TABLE fields.
    LOOP AT fields ASSIGNING FIELD-SYMBOL(<f>).
      <f> = condense( <f> ).
    ENDLOOP.
    DELETE fields WHERE table_line IS INITIAL.
    IF lines( fields ) > max_fields.
      DELETE fields FROM max_fields + 1.
    ENDIF.
    IF safe_name( view ) = abap_false OR safe_name( key_field ) = abap_false.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'The context allowlist entry is invalid' http_status = 500 ).
    ENDIF.
    LOOP AT fields INTO DATA(name).
      IF safe_name( name ) = abap_false.
        RAISE EXCEPTION NEW zcx_sfagents( detail = 'The context allowlist entry is invalid' http_status = 500 ).
      ENDIF.
    ENDLOOP.

    DATA(columns) = key_field.
    IF display_field IS NOT INITIAL AND safe_name( display_field ) = abap_true AND display_field <> key_field.
      columns = |{ columns }, { display_field }|.
    ELSEIF display_field <> key_field.
      display_field = ``.
    ENDIF.
    LOOP AT fields INTO name WHERE table_line <> key_field AND table_line <> display_field.
      columns = |{ columns }, { name }|.
    ENDLOOP.

    DATA table_ref TYPE REF TO data.
    FIELD-SYMBOLS <rows> TYPE STANDARD TABLE.
    TRY.
        CREATE DATA table_ref TYPE STANDARD TABLE OF (view).
        ASSIGN table_ref->* TO <rows>.
        " Numeric document keys are stored with leading zeros; offer both forms of the key.
        DATA(padded) = key.
        IF key CO '0123456789'.
          DATA(row_type) = CAST cl_abap_structdescr( CAST cl_abap_tabledescr( cl_abap_typedescr=>describe_by_data( <rows> ) )->get_table_line_type( ) ).
          DATA(components) = row_type->get_components( ).
          READ TABLE components INTO DATA(comp) WITH KEY name = to_upper( key_field ).
          IF sy-subrc = 0.
            DATA(width) = comp-type->length / cl_abap_char_utilities=>charsize.
            IF width > strlen( key ).
              padded = |{ key ALPHA = IN WIDTH = width }|.
            ENDIF.
          ENDIF.
        ENDIF.
        DATA(where) = |{ key_field } = { quote( padded ) }|.
        SELECT (columns) FROM (view) WHERE (where) INTO CORRESPONDING FIELDS OF TABLE @<rows> UP TO 1 ROWS.
      CATCH cx_root INTO DATA(e).
        RAISE EXCEPTION NEW zcx_sfagents( detail = |The context view could not be read: { e->get_text( ) }| http_status = 500 ).
    ENDTRY.
    IF <rows> IS INITIAL.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'No such object, or you are not authorized to see it' http_status = 404 ).
    ENDIF.
    READ TABLE <rows> INDEX 1 ASSIGNING FIELD-SYMBOL(<row>).

    DATA(fields_json) = ``.
    DATA(shown) = 0.
    LOOP AT fields INTO name.
      ASSIGN COMPONENT name OF STRUCTURE <row> TO FIELD-SYMBOL(<v>).
      IF sy-subrc <> 0.
        CONTINUE.
      ENDIF.
      fields_json = fields_json && COND string( WHEN shown > 0 THEN `,` ) &&
        |"{ escape( val = name format = cl_abap_format=>e_json_string ) }":"{ escape( val = fmt( <v> ) format = cl_abap_format=>e_json_string ) }"|.
      shown = shown + 1.
    ENDLOOP.
    DATA(display) = ``.
    IF display_field IS NOT INITIAL.
      ASSIGN COMPONENT display_field OF STRUCTURE <row> TO FIELD-SYMBOL(<d>).
      IF sy-subrc = 0.
        display = fmt( <d> ).
      ENDIF.
    ENDIF.
    json = |\{"semanticObject":"{ escape( val = semantic_object format = cl_abap_format=>e_json_string ) }",| &&
           |"key":"{ escape( val = key format = cl_abap_format=>e_json_string ) }",| &&
           |"displayValue":"{ escape( val = display format = cl_abap_format=>e_json_string ) }","fields":\{{ fields_json }\}\}|.
  ENDMETHOD.
ENDCLASS.
