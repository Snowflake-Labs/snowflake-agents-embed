@EndUserText.label : 'Snowflake Agents GUI launch codes, sessions and mailbox'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zsfagents_lch {
  key client : abap.clnt not null;
  key launch_code : abap.char(64) not null;
  uname      : abap.char(12);
  expires_at : abap.dec(15,0);
  is_used    : abap.char(1);
  payload    : abap.string(0);

}
