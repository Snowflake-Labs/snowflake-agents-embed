REPORT zsfagents_gui.
" Snowflake Agents in SAP GUI (transaction ZSFAGENTS_GUI). Opens the chat in an HTML viewer docked to this window. The viewer's
" browser control has no SAP session, so the report issues a single-use launch code for this user (60 seconds) and starts the
" anonymous GUI page with it. Field reads and writes come back as SAPEVENTs and run here, under this user's authorizations.
" Needs SAP GUI for Windows 7.70+ with the Edge (WebView2) browser control; see docs/sap/sap-install.md.

PARAMETERS p_obj TYPE c LENGTH 30 LOWER CASE DEFAULT 'SalesOrder'.
PARAMETERS p_key TYPE c LENGTH 40 LOWER CASE.

CLASS lcl_app DEFINITION FINAL.
  PUBLIC SECTION.
    CLASS-DATA viewer TYPE REF TO cl_gui_html_viewer.
    CLASS-DATA dock TYPE REF TO cl_gui_docking_container.
    CLASS-METHODS start.
    CLASS-METHODS on_event FOR EVENT sapevent OF cl_gui_html_viewer IMPORTING action postdata.
  PRIVATE SECTION.
    CLASS-METHODS base_url RETURNING VALUE(url) TYPE string.
ENDCLASS.

CLASS lcl_app IMPLEMENTATION.
  METHOD base_url.
    url = zcl_sfagents_cfg=>get( 'GUI_BASE_URL' ).
    IF url IS INITIAL.
      cl_http_server=>get_location( EXPORTING protocol = 'https' IMPORTING host = DATA(host) port = DATA(port) ).
      url = |https://{ host }:{ port }|.
    ENDIF.
    url = shift_right( val = url sub = '/' ).
  ENDMETHOD.

  METHOD start.
    TRY.
        DATA(code) = zcl_sfagents_launch=>create( ).
      CATCH zcx_sfagents INTO DATA(err).
        MESSAGE err->detail TYPE 'S' DISPLAY LIKE 'E'.
        RETURN.
    ENDTRY.
    DATA(page) = |{ base_url( ) }/sap/bc/zsfagents_gui/page?sap-client={ sy-mandt }&code={ code }|.
    IF p_obj IS NOT INITIAL.
      page = |{ page }&so={ cl_http_utility=>escape_url( condense( p_obj ) ) }|.
      IF p_key IS NOT INITIAL.
        page = |{ page }&key={ cl_http_utility=>escape_url( condense( p_key ) ) }|.
      ENDIF.
    ENDIF.
    dock = NEW #( repid = sy-repid dynnr = sy-dynnr side = cl_gui_docking_container=>dock_at_right extension = 900 ).
    viewer = NEW #( parent = dock ).
    viewer->set_registered_events( VALUE #( ( eventid = cl_gui_html_viewer=>m_id_sapevent appl_event = abap_true ) ) ).
    SET HANDLER on_event FOR viewer.
    viewer->show_url( url = CONV cndp_url( page ) ).
  ENDMETHOD.

  METHOD on_event.
    " postdata is the urlencoded form body: id=<request id>&d=<json>
    DATA(body) = concat_lines_of( table = postdata ).
    FIND REGEX '(?:^|&)id=([0-9a-f]{32})' IN body SUBMATCHES DATA(id).
    FIND REGEX '(?:^|&)d=([^&]*)' IN body SUBMATCHES DATA(encoded).
    DATA(data) = cl_http_utility=>unescape_url( replace( val = encoded sub = '+' with = ' ' occ = 0 ) ).
    zcl_sfagents_gui_events=>handle( EXPORTING kind = to_lower( CONV string( action ) ) id = id data = data IMPORTING open_url = DATA(open_url) ).
    IF open_url IS NOT INITIAL.
      cl_gui_frontend_services=>execute( EXPORTING document = open_url EXCEPTIONS OTHERS = 1 ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.

START-OF-SELECTION.
  lcl_app=>start( ).
  WRITE / 'Snowflake Agents is open. Close this window to end the session.'.

AT USER-COMMAND.
  cl_gui_cfw=>dispatch( ).
