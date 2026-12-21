CLASS zcl_sfagents_cfg DEFINITION PUBLIC FINAL CREATE PRIVATE.
  PUBLIC SECTION.
    CLASS-METHODS get
      IMPORTING item TYPE csequence fallback TYPE string DEFAULT ''
      RETURNING VALUE(result) TYPE string.
    CLASS-METHODS list
      IMPORTING item TYPE csequence
      RETURNING VALUE(items) TYPE string_table.
    "! CDS field names for the SPA: the token after the last '.' so SalesOrder.PurchaseOrderByCustomer and
    "! PurchaseOrderByCustomer both become PurchaseOrderByCustomer.
    CLASS-METHODS field_names
      IMPORTING item TYPE csequence
      RETURNING VALUE(items) TYPE string_table.
    CLASS-METHODS flag
      IMPORTING item TYPE csequence
      RETURNING VALUE(on) TYPE abap_bool.
    "! The caller holds the role named by ALLOWED_ROLE (default ZSFAGENTS_USER); '*' allows every logged-on user.
    CLASS-METHODS user_allowed
      IMPORTING role_item TYPE csequence DEFAULT 'ALLOWED_ROLE' role_default TYPE string DEFAULT 'ZSFAGENTS_USER' uname TYPE syuname DEFAULT sy-uname
      RETURNING VALUE(ok) TYPE abap_bool.
ENDCLASS.

CLASS zcl_sfagents_cfg IMPLEMENTATION.
  METHOD get.
    DATA(n) = to_upper( CONV string( item ) ).
    SELECT SINGLE cfg_value FROM zsfagents_cfg WHERE cfg_name = @n INTO @DATA(v).
    result = COND #( WHEN sy-subrc = 0 AND v IS NOT INITIAL THEN condense( v ) ELSE fallback ).
  ENDMETHOD.

  METHOD list.
    SPLIT get( item ) AT ',' INTO TABLE items.
    LOOP AT items ASSIGNING FIELD-SYMBOL(<i>).
      <i> = condense( <i> ).
    ENDLOOP.
    DELETE items WHERE table_line IS INITIAL.
  ENDMETHOD.

  METHOD field_names.
    DATA parts TYPE string_table.
    items = list( item ).
    LOOP AT items ASSIGNING FIELD-SYMBOL(<i>).
      CLEAR parts.
      SPLIT <i> AT '.' INTO TABLE parts.
      <i> = parts[ lines( parts ) ].
    ENDLOOP.
  ENDMETHOD.

  METHOD flag.
    on = xsdbool( to_upper( get( item ) ) = 'X' OR to_upper( get( item ) ) = 'TRUE' ).
  ENDMETHOD.

  METHOD user_allowed.
    DATA(role) = to_upper( get( item = role_item fallback = role_default ) ).
    IF role = '*'.
      ok = abap_true.
      RETURN.
    ENDIF.
    SELECT SINGLE uname FROM agr_users
      WHERE agr_name = @role AND uname = @uname AND from_dat <= @sy-datum AND to_dat >= @sy-datum
      INTO @DATA(u).
    ok = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.
ENDCLASS.
