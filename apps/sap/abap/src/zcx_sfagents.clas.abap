CLASS zcx_sfagents DEFINITION PUBLIC INHERITING FROM cx_static_check FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    DATA detail TYPE string READ-ONLY.
    DATA http_status TYPE i READ-ONLY.
    METHODS constructor IMPORTING detail TYPE string http_status TYPE i DEFAULT 400.
ENDCLASS.

CLASS zcx_sfagents IMPLEMENTATION.
  METHOD constructor.
    super->constructor( ).
    me->detail = detail.
    me->http_status = http_status.
  ENDMETHOD.
ENDCLASS.
