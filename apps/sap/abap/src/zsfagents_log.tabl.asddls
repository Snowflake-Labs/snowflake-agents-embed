@EndUserText.label : 'Snowflake Agents write-back log'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zsfagents_log {
  key client : abap.clnt not null;
  key log_id : abap.char(32) not null;
  created_at : abap.dec(15,0);
  uname      : abap.char(12);
  action_kind: abap.char(30);
  obj_name   : abap.char(40);
  objkey     : abap.char(80);
  state     : abap.char(10);
  message   : abap.char(255);

}
