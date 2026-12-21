@EndUserText.label : 'Snowflake Agents configuration'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zsfagents_cfg {
  key client : abap.clnt not null;
  key cfg_name  : abap.char(40) not null;
  cfg_value : abap.char(255);

}
