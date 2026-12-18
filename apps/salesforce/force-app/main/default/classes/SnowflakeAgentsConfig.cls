public with sharing class SnowflakeAgentsConfig {
    @TestVisible private static Snowflake_Agents_Config__mdt configOverride;

    public static Snowflake_Agents_Config__mdt load() {
        Snowflake_Agents_Config__mdt c = configOverride != null
            ? configOverride
            : Snowflake_Agents_Config__mdt.getInstance('Default');
        if (c == null || String.isBlank(c.Edge_Url__c)) {
            throw new AuraHandledException('Snowflake Agents is not configured. Run scripts/deploy-sfdc.sh.');
        }
        return c;
    }

    public static String stripTrailingSlash(String v) {
        if (String.isBlank(v)) return v;
        String t = v.trim();
        while (t.endsWith('/')) t = t.substring(0, t.length() - 1);
        return t;
    }

    /** `--c` goes on the My Domain label; instance/sandbox labels stay between it and vf.force.com. */
    public static String visualforceOrigin(Snowflake_Agents_Config__mdt c, String orgHost) {
        if (c != null && String.isNotBlank(c.Visualforce_Origin__c)) return stripTrailingSlash(c.Visualforce_Origin__c);
        String stem;
        if (orgHost.endsWith('.my.salesforce.com')) stem = orgHost.removeEnd('.my.salesforce.com');
        else if (orgHost.endsWith('.lightning.force.com')) stem = orgHost.removeEnd('.lightning.force.com');
        else throw new AuraHandledException('Cannot derive the Visualforce origin from ' + orgHost + '. Set Visualforce_Origin__c.');
        Integer dot = stem.indexOf('.');
        String myDomain = dot == -1 ? stem : stem.substring(0, dot);
        String middle = dot == -1 ? '' : stem.substring(dot + 1) + '.';
        return 'https://' + myDomain + '--c.' + middle + 'vf.force.com';
    }

    public static String lightningOrigin(String orgHost) {
        if (orgHost.endsWith('.my.salesforce.com')) return 'https://' + orgHost.removeEnd('.my.salesforce.com') + '.lightning.force.com';
        return 'https://' + orgHost;
    }
}
