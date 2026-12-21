public with sharing class SnowflakeAgentsController {
    public class Session {
        @AuraEnabled public String edgeBase;
        @AuraEnabled public String visualforceOrigin;
        @AuraEnabled public String lightningOrigin;
        @AuraEnabled public String authMode;
        @AuraEnabled public String defaultAgentFqn;
        @AuraEnabled public String userName;
        @AuraEnabled public String locale;
    }

    @AuraEnabled(cacheable=true)
    public static Session getConfig() {
        Snowflake_Agents_Config__mdt c = SnowflakeAgentsConfig.load();
        String host = URL.getOrgDomainUrl().getHost();
        Session s = new Session();
        s.edgeBase = SnowflakeAgentsConfig.stripTrailingSlash(c.Edge_Url__c);
        s.visualforceOrigin = SnowflakeAgentsConfig.visualforceOrigin(c, host);
        s.lightningOrigin = SnowflakeAgentsConfig.lightningOrigin(host);
        s.authMode = String.isBlank(c.Auth_Mode__c) ? 'external-oauth' : c.Auth_Mode__c;
        s.defaultAgentFqn = c.Default_Agent_Fqn__c;
        s.userName = UserInfo.getFirstName();
        s.locale = UserInfo.getLocale();
        return s;
    }

    /** Never cacheable: a cached wire result would keep an expired JWT alive. */
    @AuraEnabled(cacheable=false)
    public static SnowflakeAgentsJwt.Token getJwt() {
        try {
            return SnowflakeAgentsJwt.mintForCurrentUser(SnowflakeAgentsConfig.load());
        } catch (SnowflakeAgentsJwt.JwtException e) {
            throw new AuraHandledException(e.getMessage());
        }
    }
}
