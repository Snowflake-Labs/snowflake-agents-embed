CLASS zcl_sfagents_jwt DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES:
      BEGIN OF ty_issuer,
        issuer   TYPE string,
        kid      TYPE string,
        cert_pem TYPE string,
      END OF ty_issuer.
    TYPES:
      BEGIN OF ty_minted,
        token      TYPE string,
        expires_in TYPE i,
      END OF ty_minted.
    CONSTANTS max_ttl_s TYPE i VALUE 120.

    "! A short-lived RS256 JWT for the calling user, signed with the PSE of SSF application SIGN_APPLICATION (default ZSFAGT).
    CLASS-METHODS mint IMPORTING uname TYPE syuname DEFAULT sy-uname RETURNING VALUE(minted) TYPE ty_minted RAISING zcx_sfagents.
    "! The issuer name, key id and certificate the edge must pin (SAP_JWT_ISSUERS).
    CLASS-METHODS issuer_info RETURNING VALUE(info) TYPE ty_issuer RAISING zcx_sfagents.

    "! The SAP user's full name, or empty.
    CLASS-METHODS user_name IMPORTING uname TYPE syuname DEFAULT sy-uname RETURNING VALUE(name) TYPE string.

  PRIVATE SECTION.
    TYPES:
      BEGIN OF ty_header,
        alg TYPE string,
        typ TYPE string,
        kid TYPE string,
      END OF ty_header,
      BEGIN OF ty_claims,
        iss   TYPE string,
        aud   TYPE string,
        sub   TYPE string,
        sid   TYPE string,
        cli   TYPE string,
        email TYPE string,
        name  TYPE string,
        jti   TYPE string,
        iat   TYPE i,
        exp   TYPE i,
      END OF ty_claims.
    CLASS-METHODS application RETURNING VALUE(app) TYPE ssfappl.
    CLASS-METHODS certificate IMPORTING app TYPE ssfappl RETURNING VALUE(cert) TYPE xstring RAISING zcx_sfagents.
    CLASS-METHODS kid_of IMPORTING cert TYPE xstring RETURNING VALUE(kid) TYPE string.
    CLASS-METHODS b64url IMPORTING bin TYPE xstring RETURNING VALUE(val) TYPE string.
    CLASS-METHODS json IMPORTING data TYPE any RETURNING VALUE(text) TYPE string.
    CLASS-METHODS sign IMPORTING app TYPE ssfappl input TYPE xstring RETURNING VALUE(signature) TYPE xstring RAISING zcx_sfagents.
    CLASS-METHODS user_email IMPORTING uname TYPE syuname DEFAULT sy-uname RETURNING VALUE(email) TYPE string.
ENDCLASS.

CLASS zcl_sfagents_jwt IMPLEMENTATION.
  METHOD application.
    app = to_upper( zcl_sfagents_cfg=>get( item = 'SIGN_APPLICATION' fallback = 'ZSFAGT' ) ).
  ENDMETHOD.

  METHOD certificate.
    TRY.
        DATA(pse) = NEW cl_abap_pse( iv_context = 'SSFA' iv_application = app iv_load_from_db = abap_true ).
        pse->get_own_certificate( IMPORTING ev_own_cert = cert ).
      CATCH cx_root INTO DATA(e).
        RAISE EXCEPTION NEW zcx_sfagents( detail = |Signing key of application { app } is not available: { e->get_text( ) }| http_status = 500 ).
    ENDTRY.
  ENDMETHOD.

  METHOD kid_of.
    cl_abap_message_digest=>calculate_hash_for_raw( EXPORTING if_algorithm = 'SHA256' if_data = cert IMPORTING ef_hashxstring = DATA(hash) ).
    kid = to_lower( substring( val = CONV string( hash ) off = 0 len = 16 ) ).
  ENDMETHOD.

  METHOD b64url.
    val = cl_http_utility=>encode_x_base64( bin ).
    REPLACE ALL OCCURRENCES OF REGEX '[\r\n=]' IN val WITH ''.
    REPLACE ALL OCCURRENCES OF '+' IN val WITH '-'.
    REPLACE ALL OCCURRENCES OF '/' IN val WITH '_'.
  ENDMETHOD.

  METHOD json.
    text = /ui2/cl_json=>serialize( data = data compress = abap_true pretty_name = /ui2/cl_json=>pretty_mode-low_case ).
  ENDMETHOD.

  METHOD user_email.
    SELECT SINGLE addrnumber, persnumber FROM usr21 WHERE bname = @uname INTO @DATA(adr).
    IF sy-subrc <> 0.
      RETURN.
    ENDIF.
    SELECT SINGLE smtp_addr FROM adr6 WHERE addrnumber = @adr-addrnumber AND persnumber = @adr-persnumber INTO @DATA(mail).
    IF sy-subrc = 0.
      email = to_lower( condense( CONV string( mail ) ) ).
    ENDIF.
  ENDMETHOD.

  METHOD user_name.
    SELECT SINGLE addrnumber, persnumber FROM usr21 WHERE bname = @uname INTO @DATA(adr).
    IF sy-subrc <> 0.
      RETURN.
    ENDIF.
    SELECT SINGLE name_text FROM adrp WHERE persnumber = @adr-persnumber INTO @DATA(text).
    IF sy-subrc = 0.
      name = condense( CONV string( text ) ).
    ENDIF.
  ENDMETHOD.

  METHOD sign.
    DATA: toolkit TYPE ssfparms-ssftoolkit, format TYPE ssfparms-ssfformat, pab TYPE ssfparms-pab, pabpw TYPE ssfparms-pabpw,
          profid TYPE ssfargs-profileid, prof TYPE ssfargs-profile, profpw TYPE ssfargs-profilepw, ssf_hash TYPE ssfargs-hashalg,
          ssf_enc TYPE ssfargs-encralg, inc TYPE ssfargs-inccerts, det TYPE ssfargs-detached, dist TYPE ssfargs-distrib,
          found TYPE ssfargs-applic.
    CALL FUNCTION 'SSF_GET_PARAMETER'
      EXPORTING mandt = sy-mandt application = app
      IMPORTING appfound = found ssftoolkit = toolkit str_format = format str_pab = pab str_pab_password = pabpw
                str_profileid = profid str_profile = prof str_profilepw = profpw str_hashalg = ssf_hash
                str_encralg = ssf_enc b_inccerts = inc b_detached = det b_distrib = dist
      EXCEPTIONS ssf_parameter_not_found = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |SSF application { app } is not defined| http_status = 500 ).
    ENDIF.

    DATA input_rows TYPE STANDARD TABLE OF ssfbin WITH EMPTY KEY.
    DATA(total) = xstrlen( input ).
    DATA(off) = 0.
    WHILE off < total.
      DATA(chunk) = nmin( val1 = 255 val2 = total - off ).
      APPEND VALUE ssfbin( bindata = input+off(chunk) ) TO input_rows.
      off = off + chunk.
    ENDWHILE.
    DATA signer TYPE STANDARD TABLE OF ssfinfo WITH EMPTY KEY.
    APPEND VALUE ssfinfo( id = profid profile = prof ) TO signer.
    DATA output_rows TYPE STANDARD TABLE OF ssfbin WITH EMPTY KEY.
    DATA out_len TYPE ssfparms-sigdatalen.
    DATA crc TYPE ssfparms-ssfcrc.
    CALL FUNCTION 'SSF_KRN_SIGN'
      EXPORTING ssftoolkit = toolkit str_format = 'PKCS1-V1.5' b_inc_certs = abap_false b_detached = abap_true b_inenc = abap_false
                io_spec = 'T' ostr_input_data_l = total str_hashalg = 'SHA256'
      IMPORTING ostr_signed_data_l = out_len crc = crc
      TABLES ostr_input_data = input_rows signer = signer ostr_signed_data = output_rows
      EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION NEW zcx_sfagents( detail = |Signing failed (SSF rc { sy-subrc }, crc { crc })| http_status = 500 ).
    ENDIF.
    LOOP AT output_rows INTO DATA(row).
      signature = signature && row-bindata.
    ENDLOOP.
    signature = signature(out_len).
  ENDMETHOD.

  METHOD issuer_info.
    DATA(app) = application( ).
    DATA(cert) = certificate( app ).
    info-issuer = |sap:{ sy-sysid }/{ sy-mandt }|.
    info-kid = kid_of( cert ).
    DATA(b64) = cl_http_utility=>encode_x_base64( cert ).
    REPLACE ALL OCCURRENCES OF REGEX '[\r\n]' IN b64 WITH ''.
    DATA(pem) = |-----BEGIN CERTIFICATE-----{ cl_abap_char_utilities=>newline }|.
    DATA(pos) = 0.
    WHILE pos < strlen( b64 ).
      pem = pem && substring( val = b64 off = pos len = nmin( val1 = 64 val2 = strlen( b64 ) - pos ) ) && cl_abap_char_utilities=>newline.
      pos = pos + 64.
    ENDWHILE.
    info-cert_pem = pem && |-----END CERTIFICATE-----|.
  ENDMETHOD.

  METHOD mint.
    DATA(app) = application( ).
    DATA(aud) = zcl_sfagents_cfg=>get( 'AUDIENCE' ).
    IF aud IS INITIAL.
      RAISE EXCEPTION NEW zcx_sfagents( detail = 'AUDIENCE is not configured (ZSFAGENTS_CFG)' http_status = 500 ).
    ENDIF.
    DATA(ttl) = max_ttl_s.
    DATA(configured) = zcl_sfagents_cfg=>get( 'TTL_S' ).
    IF configured CO '0123456789' AND configured IS NOT INITIAL.
      ttl = nmin( val1 = max_ttl_s val2 = nmax( val1 = 30 val2 = CONV i( configured ) ) ).
    ENDIF.

    DATA(cert) = certificate( app ).
    GET TIME STAMP FIELD DATA(now).
    DATA(iat) = CONV i( cl_abap_tstmp=>subtract( tstmp1 = now tstmp2 = CONV timestamp( '19700101000000' ) ) ).
    TRY.
        DATA(jti) = cl_system_uuid=>create_uuid_c32_static( ).
      CATCH cx_uuid_error INTO DATA(ue).
        RAISE EXCEPTION NEW zcx_sfagents( detail = ue->get_text( ) http_status = 500 ).
    ENDTRY.

    DATA(header) = VALUE ty_header( alg = 'RS256' typ = 'JWT' kid = kid_of( cert ) ).
    DATA(claims) = VALUE ty_claims(
      iss = |sap:{ sy-sysid }/{ sy-mandt }| aud = aud sub = CONV string( uname ) sid = CONV string( sy-sysid ) cli = CONV string( sy-mandt )
      email = user_email( uname ) name = user_name( uname ) jti = CONV string( jti ) iat = iat exp = iat + ttl ).

    DATA(signing_input) = b64url( cl_abap_codepage=>convert_to( json( header ) ) ) && `.` && b64url( cl_abap_codepage=>convert_to( json( claims ) ) ).
    DATA(signature) = sign( app = app input = cl_abap_codepage=>convert_to( signing_input ) ).
    minted = VALUE #( token = signing_input && `.` && b64url( signature ) expires_in = ttl ).
  ENDMETHOD.
ENDCLASS.
