CLASS zcl_sfa_sign DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sfa_sign IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    CONSTANTS app TYPE ssfappl VALUE 'ZSFAGT'.
    DATA pse_name TYPE ssfpsename.
    DATA profile TYPE localfile.

    " 1. Create the PSE once.
    TRY.
        cl_abap_pse=>get_pse_file_name( EXPORTING iv_context = 'SSFA' iv_application = app IMPORTING ev_psename = pse_name ev_profile = profile ).
        DATA(probe) = NEW cl_abap_pse( iv_context = 'SSFA' iv_application = app iv_load_from_db = abap_true ).
        out->write( |PSE exists: { pse_name }| ).
      CATCH cx_root INTO DATA(nf).
        out->write( |PSE not found ({ nf->get_text( ) }); creating| ).
        TRY.
            DATA(pse) = NEW cl_abap_pse( iv_subject = `CN=ZSFAGT, OU=Snowflake Agents, O=sfagents` iv_algorithm = 'R' iv_key_length = 2048 ).
            pse->create_key_pair( iv_subject = `CN=ZSFAGT, OU=Snowflake Agents, O=sfagents` iv_algorithm = 'R' iv_key_length = 2048 ).
            pse->save( iv_context = 'SSFA' iv_application = app iv_generate_application = abap_true iv_description = 'Snowflake Agents JWT signing' ).
            out->write( |PSE created| ).
          CATCH cx_root INTO DATA(ce).
            out->write( |CREATE FAILED: { ce->get_text( ) }| ).
            RETURN.
        ENDTRY.
    ENDTRY.

    " 2. Read the certificate back.
    TRY.
        DATA(loaded) = NEW cl_abap_pse( iv_context = 'SSFA' iv_application = app iv_load_from_db = abap_true ).
        loaded->get_own_certificate( IMPORTING ev_own_cert = DATA(cert) ).
        out->write( |CERT_B64: { cl_http_utility=>encode_x_base64( cert ) }| ).
      CATCH cx_root INTO DATA(ge).
        out->write( |CERT FAILED: { ge->get_text( ) }| ).
    ENDTRY.

    " 3. Sign with SSF_KRN_SIGN using the application's parameters.
    DATA: toolkit TYPE ssfparms-ssftoolkit, format TYPE ssfparms-ssfformat, hashalg TYPE ssfparms-ssfhashalg,
          pab TYPE ssfparms-pab, pabpw TYPE ssfparms-pabpw, profid TYPE ssfargs-profileid, prof TYPE ssfargs-profile,
          profpw TYPE ssfargs-profilepw, ssf_hash TYPE ssfargs-hashalg, ssf_enc TYPE ssfargs-encralg,
          inc TYPE ssfargs-inccerts, det TYPE ssfargs-detached, dist TYPE ssfargs-distrib, found TYPE ssfargs-applic.
    CALL FUNCTION 'SSF_GET_PARAMETER'
      EXPORTING mandt = sy-mandt application = app
      IMPORTING appfound = found ssftoolkit = toolkit str_format = format str_pab = pab str_pab_password = pabpw
                str_profileid = profid str_profile = prof str_profilepw = profpw str_hashalg = ssf_hash
                str_encralg = ssf_enc b_inccerts = inc b_detached = det b_distrib = dist
      EXCEPTIONS ssf_parameter_not_found = 1.
    out->write( |SSF_GET_PARAMETER rc { sy-subrc }: toolkit { toolkit } format { format } hash { ssf_hash } profileid { profid } profile { prof }| ).

    DATA(payload) = cl_abap_codepage=>convert_to( `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJBTElDRSJ9` ).
    DATA input TYPE STANDARD TABLE OF ssfbin WITH EMPTY KEY.
    DATA(off) = 0.
    DATA(total) = xstrlen( payload ).
    WHILE off < total.
      DATA(chunk) = nmin( val1 = 255 val2 = total - off ).
      DATA row TYPE ssfbin.
      CLEAR row.
      row-bindata = payload+off(chunk).
      APPEND row TO input.
      off = off + chunk.
    ENDWHILE.
    DATA signer TYPE STANDARD TABLE OF ssfinfo WITH EMPTY KEY.
    APPEND VALUE ssfinfo( id = profid profile = prof ) TO signer.
    DATA output TYPE STANDARD TABLE OF ssfbin WITH EMPTY KEY.
    DATA out_len TYPE ssfparms-sigdatalen.
    DATA crc TYPE ssfparms-ssfcrc.

    DO 2 TIMES.
      DATA(fmt) = SWITCH ssfparms-ssfformat( sy-index WHEN 1 THEN 'PKCS1-V1.5' ELSE 'PKCS7' ).
      CLEAR: output, out_len, crc.
      CALL FUNCTION 'SSF_KRN_SIGN'
        EXPORTING ssftoolkit = toolkit str_format = fmt b_inc_certs = abap_false b_detached = abap_true b_inenc = abap_false
                  io_spec = 'T' ostr_input_data_l = total str_hashalg = 'SHA256'
        IMPORTING ostr_signed_data_l = out_len crc = crc
        TABLES ostr_input_data = input signer = signer ostr_signed_data = output
        EXCEPTIONS OTHERS = 1.
      IF sy-subrc <> 0.
        out->write( |SIGN { fmt } failed: subrc { sy-subrc } crc { crc }| ).
        CONTINUE.
      ENDIF.
      DATA sig TYPE xstring.
      CLEAR sig.
      LOOP AT output INTO row.
        sig = sig && row-bindata.
      ENDLOOP.
      sig = sig(out_len).
      out->write( |SIG_{ fmt }_B64: { cl_http_utility=>encode_x_base64( sig ) } (len { out_len }, crc { crc })| ).
    ENDDO.
  ENDMETHOD.
ENDCLASS.
