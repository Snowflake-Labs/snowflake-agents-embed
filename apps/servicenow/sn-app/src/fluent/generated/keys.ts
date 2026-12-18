import '@servicenow/sdk/global'

declare global {
    namespace Now {
        namespace Internal {
            interface Keys extends KeysRegistry {
                explicit: {
                    acl_action_log_read: {
                        table: 'sys_security_acl'
                        id: '1815d9a16577488f874767f2f79a4efa'
                    }
                    acl_page_chat: {
                        table: 'sys_security_acl'
                        id: '16ac3e54650d44dc92a7f8f1c4354b95'
                    }
                    acl_rest: {
                        table: 'sys_security_acl'
                        id: 'bfb6163380bf4664b4b95b243086d03d'
                    }
                    atf_allowlists: {
                        table: 'sys_atf_test'
                        id: '0022f73ca7a84a55b08de477185eac85'
                    }
                    atf_allowlists_step: {
                        table: 'sys_atf_step'
                        id: '7b58a930471e442b862c65764026b54e'
                    }
                    atf_context: {
                        table: 'sys_atf_test'
                        id: 'adf8e27b62c246b6afe9c0778bdd0013'
                    }
                    atf_context_step: {
                        table: 'sys_atf_step'
                        id: 'e3666a80d08c41ad9386df24516957f3'
                    }
                    atf_default_deny: {
                        table: 'sys_atf_test'
                        id: '75aa7f6565a5436db714bf1ce89749c1'
                    }
                    atf_default_deny_step: {
                        table: 'sys_atf_step'
                        id: '2d164193d12f48bca9c5670df6944512'
                    }
                    atf_jwt_config: {
                        table: 'sys_atf_test'
                        id: '42c0b4bb90eb4a4b8a9e82da4c210cdf'
                    }
                    atf_jwt_config_step: {
                        table: 'sys_atf_step'
                        id: 'dd8f4cb25d3e49d493d6a334831e8ac4'
                    }
                    atf_suite: {
                        table: 'sys_atf_test_suite'
                        id: '8c885d45508345fc8e8e18858f0c3c30'
                    }
                    atf_work_note: {
                        table: 'sys_atf_test'
                        id: '8755beedcd70485688e6b98bf036980d'
                    }
                    atf_work_note_step: {
                        table: 'sys_atf_step'
                        id: '3cd0c6b2b4eb420db9eac041e801eab4'
                    }
                    bom_json: {
                        table: 'sys_module'
                        id: '42709838ac654b5186339fb36c6ee7fc'
                    }
                    package_json: {
                        table: 'sys_module'
                        id: 'c8cf18bf1419432bae02a77f3c4695d0'
                    }
                    param_fields: {
                        table: 'sys_ws_query_parameter'
                        id: 'a0282c8c52a14a0e94ee9001d14f957f'
                    }
                    param_sys_id: {
                        table: 'sys_ws_query_parameter'
                        id: '31863812bab347b898f5867ac3337083'
                    }
                    param_table: {
                        table: 'sys_ws_query_parameter'
                        id: 'ce529604a9ae4177adde61b988c351e7'
                    }
                    portal_page_chat_column: {
                        table: 'sp_column'
                        id: '787ebcf3ef834d3988f8a95cb21ee14e'
                    }
                    portal_page_chat_container: {
                        table: 'sp_container'
                        id: '3119440272dd4ee58ce918473eb42c1d'
                    }
                    portal_page_chat_instance: {
                        table: 'sp_instance'
                        id: 'c94f7e0d336b4da5b9a420ba6307340a'
                    }
                    portal_page_chat_row: {
                        table: 'sp_row'
                        id: 'bf1a1484f2f14d71b3559db00177088c'
                    }
                    prop_allow_record_context: {
                        table: 'sys_properties'
                        id: '89ec72fc26304bea80ad2bc755c995b2'
                    }
                    prop_allow_writeback: {
                        table: 'sys_properties'
                        id: '42302ea580424c27bba70bebfef05f88'
                    }
                    prop_auth_mode: {
                        table: 'sys_properties'
                        id: '5d6afc9b60704ee79cc5c1c16029e0f9'
                    }
                    prop_create_tables: {
                        table: 'sys_properties'
                        id: '674b950af3f541fca1b3dc58ce0a9cc8'
                    }
                    prop_default_agent: {
                        table: 'sys_properties'
                        id: '47cd72c9b5514a2da460de66e1a078a6'
                    }
                    prop_edge_url: {
                        table: 'sys_properties'
                        id: '0f312fdc78e946418808fcf4a9a1ed5e'
                    }
                    prop_jwt_issuer: {
                        table: 'sys_properties'
                        id: '4359e8f14a5f46d9aa32b0c6d54b5588'
                    }
                    prop_jwt_provider: {
                        table: 'sys_properties'
                        id: 'e927fccb80474513812a9d1a8afcc020'
                    }
                    prop_jwt_ttl_s: {
                        table: 'sys_properties'
                        id: 'bc4b44118f004ece83cb98195852d276'
                    }
                    prop_jwt_user_claim: {
                        table: 'sys_properties'
                        id: '8e2e30f488a14ebfb5089d8ad2088849'
                    }
                    prop_snowflake_account_url: {
                        table: 'sys_properties'
                        id: 'dcd9bc615a2748baa969f4016a2c3c55'
                    }
                    prop_snowflake_role: {
                        table: 'sys_properties'
                        id: '183abeef8fd04f20a4c54a7fbc3e70a6'
                    }
                    prop_updatable_fields: {
                        table: 'sys_properties'
                        id: 'bb64aab7e4624dfcb64723adcdf13bc4'
                    }
                    prop_writeback_kinds: {
                        table: 'sys_properties'
                        id: 'e86473450ddd4401a1672998667156aa'
                    }
                    rest_agents: {
                        table: 'sys_ws_definition'
                        id: '483af741a6d9459a9c3199f286c09d0c'
                    }
                    route_action: {
                        table: 'sys_ws_operation'
                        id: '0691fe21a9b24e20bf48bbaa3c1d5f5e'
                    }
                    route_config: {
                        table: 'sys_ws_operation'
                        id: '770e1bc564c44b4ba057f9edf9155ce1'
                    }
                    route_context: {
                        table: 'sys_ws_operation'
                        id: '799e1ad979a44e8d8640fbe58bb71d65'
                    }
                    route_jwt: {
                        table: 'sys_ws_operation'
                        id: '83f0ceb333e94958ac0860873b827a4b'
                    }
                    si_service: {
                        table: 'sys_script_include'
                        id: 'f87545d018ee4967942a3062b84fd3f0'
                    }
                    sow_tab_macroponent: {
                        table: 'sys_ux_macroponent'
                        id: '6854b9176d1b472c8043c5c5102a6c2d'
                    }
                    sow_tab_route: {
                        table: 'sys_ux_app_route'
                        id: '9549eb32ab2d4060965d8b3f28023f78'
                    }
                    sow_tab_screen: {
                        table: 'sys_ux_screen'
                        id: 'c52b5961bd8f42fdb57e2c2b183fdfbb'
                    }
                    sow_tab_screen_type: {
                        table: 'sys_ux_screen_type'
                        id: '7a0f0cbead0c490fb11f94f25c725c3d'
                    }
                    'src_server_script-includes_SnowflakeAgentsService_js': {
                        table: 'sys_module'
                        id: 'b59e601bcc854de2b9e920eaaadabc1d'
                    }
                    widget_chat: {
                        table: 'sp_widget'
                        id: 'f7c0956ff3ee4d8f95c3cf6eba3d7cfe'
                    }
                }
                composite: [
                    {
                        table: 'sys_documentation'
                        id: '00d24744c74e48038f3eee8d510de062'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'user'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '01fce55e9658431ca8265b0b26c1f778'
                        key: {
                            document_key: '7b58a930471e442b862c65764026b54e'
                            variable: '42f2564b73031300440211d8faf6a777'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: '0630dca2d06f4c28afd5a6ae6393d453'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'target_table'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sn_glider_source_artifact_m2m'
                        id: '07b54a5db8394417b3057de8b080c2ab'
                        key: {
                            application_file: '18151afaf4b544d2b8a4154338176ab4'
                            source_artifact: '30994639b75643ea91b2d313fea0a195'
                        }
                    },
                    {
                        table: 'sn_glider_source_artifact_m2m'
                        id: '0874e7b399544c279b5326f4da275ca6'
                        key: {
                            application_file: '680676b46d7b45ababb7f0396febcba7'
                            source_artifact: '30994639b75643ea91b2d313fea0a195'
                        }
                    },
                    {
                        table: 'sn_glider_source_artifact_m2m'
                        id: '08ed36da45ba4a49a806ad960022c733'
                        key: {
                            application_file: '131a769256984a05bab42be9bb3e0221'
                            source_artifact: '30994639b75643ea91b2d313fea0a195'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: '094daf3a65fe4d83b4d1e076f0785e21'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'outcome'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sys_atf_test_suite_test'
                        id: '1221dde689974bb69df01fc4c2739169'
                        key: {
                            test_suite: '8c885d45508345fc8e8e18858f0c3c30'
                            test: '42c0b4bb90eb4a4b8a9e82da4c210cdf'
                        }
                    },
                    {
                        table: 'sys_ux_lib_asset'
                        id: '131a769256984a05bab42be9bb3e0221'
                        key: {
                            name: 'x_sfagents/main.js.map'
                        }
                    },
                    {
                        table: 'sys_ui_page'
                        id: '18151afaf4b544d2b8a4154338176ab4'
                        key: {
                            endpoint: 'x_sfagents_chat.do'
                        }
                    },
                    {
                        table: 'sys_security_acl_role'
                        id: '19b21f9869f94a07b425795e2124a730'
                        key: {
                            sys_security_acl: '16ac3e54650d44dc92a7f8f1c4354b95'
                            sys_user_role: {
                                id: 'fef5206c8c2b46bc9ff908377fb007f0'
                                key: {
                                    name: 'x_sfagents.user'
                                }
                            }
                        }
                    },
                    {
                        table: 'sys_element_mapping'
                        id: '1ce9abde9b91456a8aacdbce4365a753'
                        key: {
                            id: '7b58a930471e442b862c65764026b54e'
                            table: 'var__m_atf_input_variable_41de4a935332120028bc29cac2dc349a'
                            field: 'script'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '1f69c09306074b44b8a348df342b53ee'
                        key: {
                            document_key: '2d164193d12f48bca9c5670df6944512'
                            variable: '989d9e235324220002c6435723dc3484'
                        }
                    },
                    {
                        table: 'sys_atf_test_suite_test'
                        id: '211ce450eff64d5a8cceae95defb32cc'
                        key: {
                            test_suite: '8c885d45508345fc8e8e18858f0c3c30'
                            test: '8755beedcd70485688e6b98bf036980d'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: '21cdd5464e6c4b5494d87fdd3f5daec6'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'outcome'
                        }
                    },
                    {
                        table: 'sys_security_acl_role'
                        id: '2626196070b34f0aa0f48795a5a0c0f8'
                        key: {
                            sys_security_acl: 'bfb6163380bf4664b4b95b243086d03d'
                            sys_user_role: {
                                id: 'fef5206c8c2b46bc9ff908377fb007f0'
                                key: {
                                    name: 'x_sfagents.user'
                                }
                            }
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '2f87dd920c76421284b6ff02dd2c8222'
                        key: {
                            document_key: '2d164193d12f48bca9c5670df6944512'
                            variable: '42f2564b73031300440211d8faf6a777'
                        }
                    },
                    {
                        table: 'sn_glider_source_artifact'
                        id: '30994639b75643ea91b2d313fea0a195'
                        key: {
                            name: 'x_sfagents_chat.do - BYOUI Files'
                        }
                    },
                    {
                        table: 'sys_security_acl_role'
                        id: '3216eceed10843e8b725165e2c48f27e'
                        key: {
                            sys_security_acl: '1815d9a16577488f874767f2f79a4efa'
                            sys_user_role: {
                                id: 'd0bf73f6e908420b8b4e8a03ae3922c0'
                                key: {
                                    name: 'x_sfagents.admin'
                                }
                            }
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: '3bd2eb18ae89476b8a5b8921522cc9db'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'target_sys_id'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '453b7bc5916a4c8b9c3ec4add8261bf4'
                        key: {
                            document_key: '7b58a930471e442b862c65764026b54e'
                            variable: '989d9e235324220002c6435723dc3484'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: '46948be5fcc24479bfcbf25e91628fac'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'detail'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sp_page'
                        id: '49e3708f790c4d729dfd70957cce28cf'
                        key: {
                            id: 'sfagents_chat'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '4f357d04c1bf49eebdeb14741a6a0a70'
                        key: {
                            document_key: 'dd8f4cb25d3e49d493d6a334831e8ac4'
                            variable: '989d9e235324220002c6435723dc3484'
                        }
                    },
                    {
                        table: 'sys_atf_test_suite_test'
                        id: '57b0e53f63714dedbfa53654da3faf67'
                        key: {
                            test_suite: '8c885d45508345fc8e8e18858f0c3c30'
                            test: '0022f73ca7a84a55b08de477185eac85'
                        }
                    },
                    {
                        table: 'sys_user_role_contains'
                        id: '5c0194b729ea4ab3b130a6d9965f0f00'
                        key: {
                            role: {
                                id: 'd0bf73f6e908420b8b4e8a03ae3922c0'
                                key: {
                                    name: 'x_sfagents.admin'
                                }
                            }
                            contains: {
                                id: 'fef5206c8c2b46bc9ff908377fb007f0'
                                key: {
                                    name: 'x_sfagents.user'
                                }
                            }
                        }
                    },
                    {
                        table: 'sys_ux_lib_asset'
                        id: '680676b46d7b45ababb7f0396febcba7'
                        key: {
                            name: 'x_sfagents/main'
                        }
                    },
                    {
                        table: 'sys_db_object'
                        id: '6906c184233649f0ae0bb4f23c1e90e3'
                        key: {
                            name: 'x_sfagents_action_log'
                        }
                    },
                    {
                        table: 'sys_element_mapping'
                        id: '692cf6e180414b2494d139249b6a7d95'
                        key: {
                            id: '3cd0c6b2b4eb420db9eac041e801eab4'
                            table: 'var__m_atf_input_variable_41de4a935332120028bc29cac2dc349a'
                            field: 'script'
                        }
                    },
                    {
                        table: 'sys_element_mapping'
                        id: '69494c56c9f04b3188789e02a7803057'
                        key: {
                            id: '2d164193d12f48bca9c5670df6944512'
                            table: 'var__m_atf_input_variable_41de4a935332120028bc29cac2dc349a'
                            field: 'script'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '69abbe03b2fc4864bf3e1a71012a9b4e'
                        key: {
                            document_key: 'e3666a80d08c41ad9386df24516957f3'
                            variable: '42f2564b73031300440211d8faf6a777'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '6a1ac9b41ea74b68982254f55b95f197'
                        key: {
                            document_key: '3cd0c6b2b4eb420db9eac041e801eab4'
                            variable: '42f2564b73031300440211d8faf6a777'
                        }
                    },
                    {
                        table: 'sys_atf_test_suite_test'
                        id: '74180c8ee9534a51a399bbcff689df95'
                        key: {
                            test_suite: '8c885d45508345fc8e8e18858f0c3c30'
                            test: 'adf8e27b62c246b6afe9c0778bdd0013'
                        }
                    },
                    {
                        table: 'ua_table_licensing_config'
                        id: '89e25a0c10094073ae26241e052cb866'
                        key: {
                            name: 'x_sfagents_action_log'
                        }
                    },
                    {
                        table: 'sys_ws_query_parameter_map'
                        id: '9bc420c0a0f642be83bec9e958a6de3f'
                        key: {
                            web_service_operation: '799e1ad979a44e8d8640fbe58bb71d65'
                            web_service_query_parameter: 'ce529604a9ae4177adde61b988c351e7'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: '9dd7a713cd3a4045982f51254a3cfc35'
                        key: {
                            document_key: '3cd0c6b2b4eb420db9eac041e801eab4'
                            variable: '989d9e235324220002c6435723dc3484'
                        }
                    },
                    {
                        table: 'sys_ws_query_parameter_map'
                        id: 'a9c9a46feb01450380b64a0ad8c8d428'
                        key: {
                            web_service_operation: '799e1ad979a44e8d8640fbe58bb71d65'
                            web_service_query_parameter: 'a0282c8c52a14a0e94ee9001d14f957f'
                        }
                    },
                    {
                        table: 'sys_element_mapping'
                        id: 'aa004417c38547b2afbcbc12dc0bc1b5'
                        key: {
                            id: 'dd8f4cb25d3e49d493d6a334831e8ac4'
                            table: 'var__m_atf_input_variable_41de4a935332120028bc29cac2dc349a'
                            field: 'script'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: 'ab0c98ce75fc4cc6b3ef0b574180c58f'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'NULL'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: 'b0344f83c2714889bd51931d24ac0acd'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'kind'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: 'b1d9b45db7aa47799f27822367374b75'
                        key: {
                            document_key: 'e3666a80d08c41ad9386df24516957f3'
                            variable: '989d9e235324220002c6435723dc3484'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: 'b8fa24d37aec4c2c896dccacf959e49a'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'NULL'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sys_choice'
                        id: 'c235025564a14f06b4de08b3010e79bf'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'outcome'
                            value: 'refused'
                            language: 'en'
                            dependent_value: 'NULL'
                        }
                    },
                    {
                        table: 'sys_ws_query_parameter_map'
                        id: 'c466d1402b754f489d9859b472830da2'
                        key: {
                            web_service_operation: '799e1ad979a44e8d8640fbe58bb71d65'
                            web_service_query_parameter: '31863812bab347b898f5867ac3337083'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: 'c62d7b577be149c8828b8e16d098f02a'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'kind'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sys_atf_test_suite_test'
                        id: 'ca8351a839584bf4b8f60feed33a98df'
                        key: {
                            test_suite: '8c885d45508345fc8e8e18858f0c3c30'
                            test: '75aa7f6565a5436db714bf1ce89749c1'
                        }
                    },
                    {
                        table: 'sys_element_mapping'
                        id: 'cd499ea94a5e443db0b3fc61801b7838'
                        key: {
                            id: 'e3666a80d08c41ad9386df24516957f3'
                            table: 'var__m_atf_input_variable_41de4a935332120028bc29cac2dc349a'
                            field: 'script'
                        }
                    },
                    {
                        table: 'sys_user_role'
                        id: 'd0bf73f6e908420b8b4e8a03ae3922c0'
                        key: {
                            name: 'x_sfagents.admin'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: 'e140b7eb43e8460cbfd5f00cca983b26'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'user'
                        }
                    },
                    {
                        table: 'sys_documentation'
                        id: 'e8f9168c7ddc43f48987d8d1f6abd216'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'target_sys_id'
                            language: 'en'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: 'eb85940c7c5f40668c6acbd643ecd2d5'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'detail'
                        }
                    },
                    {
                        table: 'sys_variable_value'
                        id: 'f204ddb9dcdf4ac385b700d1d0676656'
                        key: {
                            document_key: 'dd8f4cb25d3e49d493d6a334831e8ac4'
                            variable: '42f2564b73031300440211d8faf6a777'
                        }
                    },
                    {
                        table: 'sys_choice'
                        id: 'f692ed62e13f4a3ab5584034f974bd06'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'outcome'
                            value: 'applied'
                            language: 'en'
                            dependent_value: 'NULL'
                        }
                    },
                    {
                        table: 'sys_choice_set'
                        id: 'fac221d4d97f46298faa57545cc18ec8'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'outcome'
                        }
                    },
                    {
                        table: 'sys_dictionary'
                        id: 'fc813242374e4420a190b97f0786736f'
                        key: {
                            name: 'x_sfagents_action_log'
                            element: 'target_table'
                        }
                    },
                    {
                        table: 'sys_user_role'
                        id: 'fef5206c8c2b46bc9ff908377fb007f0'
                        key: {
                            name: 'x_sfagents.user'
                        }
                    },
                ]
            }
        }
    }
}
