@EndUserText.label : 'Snowflake Agents object context allowlist'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zsfagents_ctx {
  key client          : abap.clnt not null;
  key semantic_object : abap.char(40) not null;
  cds_view            : abap.char(30);
  key_field           : abap.char(30);
  display_field       : abap.char(30);
  field_list          : abap.char(255);

}
