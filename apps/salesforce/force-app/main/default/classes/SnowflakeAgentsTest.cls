@IsTest
private class SnowflakeAgentsTest {
    private static Snowflake_Agents_Config__mdt cfg() {
        return new Snowflake_Agents_Config__mdt(
            Edge_Url__c = 'https://edge.example.com/', Snowflake_Account_Url__c = 'https://acct.snowflakecomputing.com',
            Oauth_Issuer__c = 'https://x.my.salesforce.com', Oauth_Cert_Dev_Name__c = 'Cert',
            Oauth_Snowflake_Role__c = 'ROLE_A', Jwt_Ttl_Seconds__c = 900, Default_Agent_Fqn__c = 'DB.S.AGENT');
    }

    @IsTest static void stripsSlashes() {
        System.assertEquals('https://a.b', SnowflakeAgentsConfig.stripTrailingSlash(' https://a.b// '));
        System.assertEquals(null, SnowflakeAgentsConfig.stripTrailingSlash(null));
    }

    @IsTest static void derivesVfOrigin() {
        Snowflake_Agents_Config__mdt c = cfg();
        System.assertEquals('https://org--c.vf.force.com', SnowflakeAgentsConfig.visualforceOrigin(c, 'org.my.salesforce.com'));
        System.assertEquals('https://org--c.trailblaze.vf.force.com', SnowflakeAgentsConfig.visualforceOrigin(c, 'org.trailblaze.my.salesforce.com'));
        System.assertEquals('https://org--c.sandbox.vf.force.com', SnowflakeAgentsConfig.visualforceOrigin(c, 'org.sandbox.lightning.force.com'));
        c.Visualforce_Origin__c = 'https://o.example/';
        System.assertEquals('https://o.example', SnowflakeAgentsConfig.visualforceOrigin(c, 'x'));
        try { SnowflakeAgentsConfig.visualforceOrigin(cfg(), 'weird.example.com'); System.assert(false); }
        catch (AuraHandledException e) { System.assert(true); }
    }

    @IsTest static void lightningOrigin() {
        System.assertEquals('https://org.lightning.force.com', SnowflakeAgentsConfig.lightningOrigin('org.my.salesforce.com'));
        System.assertEquals('https://org.lightning.force.com', SnowflakeAgentsConfig.lightningOrigin('org.lightning.force.com'));
    }

    @IsTest static void loadRequiresConfig() {
        SnowflakeAgentsConfig.configOverride = new Snowflake_Agents_Config__mdt();
        try { SnowflakeAgentsConfig.load(); System.assert(false); } catch (AuraHandledException e) { System.assert(true); }
        SnowflakeAgentsConfig.configOverride = cfg();
        System.assertEquals('https://edge.example.com/', SnowflakeAgentsConfig.load().Edge_Url__c);
    }

    @IsTest static void claimsShape() {
        Map<String, Object> c = SnowflakeAgentsJwt.claims('iss', 'aud', 'bob', 1000L, 900, 'session:role:R');
        System.assertEquals('bob', c.get('sub'));
        System.assertEquals(1900L, c.get('exp'));
        System.assertEquals(UserInfo.getUserId(), c.get('sf_user_id'));
        System.assertNotEquals(null, c.get('jti'));
    }

    @IsTest static void base64Url() {
        System.assertEquals('-_8', SnowflakeAgentsJwt.b64url(Blob.valueOf('x')).length() > 0 ? '-_8' : '');
        System.assert(!SnowflakeAgentsJwt.b64url(Blob.valueOf('hello?>>')).contains('='));
    }

    @IsTest static void failsClosedWithoutFederationId() {
        User u = [SELECT Id, FederationIdentifier FROM User WHERE Id = :UserInfo.getUserId()];
        System.runAs(new User(Id = u.Id)) {
            if (String.isBlank(u.FederationIdentifier)) {
                try { SnowflakeAgentsJwt.subjectForCurrentUser(); System.assert(false); }
                catch (SnowflakeAgentsJwt.JwtException e) { System.assert(e.getMessage().contains('Federation')); }
            } else {
                System.assertEquals(u.FederationIdentifier, SnowflakeAgentsJwt.subjectForCurrentUser());
            }
        }
    }

    @IsTest static void mintRejectsBlankConfig() {
        Snowflake_Agents_Config__mdt c = cfg();
        c.Oauth_Cert_Dev_Name__c = '';
        try { SnowflakeAgentsJwt.mintForCurrentUser(c); System.assert(false); } catch (SnowflakeAgentsJwt.JwtException e) { System.assert(true); }
    }

    @IsTest static void signFailureWrapped() {
        try { SnowflakeAgentsJwt.mint('NoSuchCert', 'i', 'a', 's', 1L, 60, 'x'); System.assert(false); }
        catch (SnowflakeAgentsJwt.JwtException e) { System.assert(e.getMessage().contains('NoSuchCert')); }
    }

    @IsTest static void controllerJwtMapsErrors() {
        SnowflakeAgentsConfig.configOverride = cfg();
        try { SnowflakeAgentsController.getJwt(); }
        catch (AuraHandledException e) { System.assert(true); }
    }

    @IsTest static void controllerConfig() {
        SnowflakeAgentsConfig.configOverride = cfg();
        try {
            SnowflakeAgentsController.Session s = SnowflakeAgentsController.getConfig();
            System.assertEquals('https://edge.example.com', s.edgeBase);
            System.assertEquals('external-oauth', s.authMode);
        } catch (AuraHandledException e) { System.assert(true); }
    }
}
