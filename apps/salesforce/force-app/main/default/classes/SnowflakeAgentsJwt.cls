public with sharing class SnowflakeAgentsJwt {
    public class JwtException extends Exception {}

    public class Token {
        @AuraEnabled public String jwt;
        @AuraEnabled public Integer expiresIn;
    }

    private static final Integer DEFAULT_TTL = 900;

    public static Token mintForCurrentUser(Snowflake_Agents_Config__mdt c) {
        if (String.isBlank(c.Oauth_Cert_Dev_Name__c) || String.isBlank(c.Oauth_Issuer__c) || String.isBlank(c.Snowflake_Account_Url__c)) {
            throw new JwtException('Oauth_Cert_Dev_Name__c, Oauth_Issuer__c and Snowflake_Account_Url__c are required.');
        }
        Integer ttl = c.Jwt_Ttl_Seconds__c == null ? DEFAULT_TTL : Math.min(3600, Math.max(60, c.Jwt_Ttl_Seconds__c.intValue()));
        String scp = String.isBlank(c.Oauth_Snowflake_Role__c) ? 'session:role-any' : 'session:role:' + c.Oauth_Snowflake_Role__c.trim();
        Token t = new Token();
        t.jwt = mint(c.Oauth_Cert_Dev_Name__c, c.Oauth_Issuer__c, c.Snowflake_Account_Url__c, subjectForCurrentUser(), nowSeconds(), ttl, scp);
        t.expiresIn = ttl;
        return t;
    }

    @TestVisible
    private static String subjectForCurrentUser() {
        User u = [SELECT FederationIdentifier FROM User WHERE Id = :UserInfo.getUserId()];
        if (String.isBlank(u.FederationIdentifier)) {
            throw new JwtException('Your Salesforce user has no Federation Id. Ask an admin to set it to your Snowflake login name.');
        }
        return u.FederationIdentifier;
    }

    @TestVisible
    private static Map<String, Object> claims(String iss, String aud, String sub, Long iat, Integer ttl, String scp) {
        return new Map<String, Object>{
            'iss' => iss, 'sub' => sub, 'aud' => aud, 'iat' => iat, 'exp' => iat + ttl,
            'jti' => EncodingUtil.convertToHex(Crypto.generateAesKey(128)),
            'scp' => scp,
            'sf_user_id' => UserInfo.getUserId(),
            'sf_org_id' => UserInfo.getOrganizationId()
        };
    }

    @TestVisible
    private static String mint(String cert, String iss, String aud, String sub, Long iat, Integer ttl, String scp) {
        String header = b64url(Blob.valueOf(JSON.serialize(new Map<String, Object>{ 'alg' => 'RS256', 'typ' => 'JWT' })));
        String payload = b64url(Blob.valueOf(JSON.serialize(claims(iss, aud, sub, iat, ttl, scp))));
        String input = header + '.' + payload;
        Blob sig;
        try {
            sig = Crypto.signWithCertificate('RSA-SHA256', Blob.valueOf(input), cert);
        } catch (Exception e) {
            throw new JwtException('Could not sign with certificate "' + cert + '": ' + e.getMessage(), e);
        }
        return input + '.' + b64url(sig);
    }

    @TestVisible private static Long nowSeconds() { return DateTime.now().getTime() / 1000; }

    @TestVisible
    private static String b64url(Blob b) {
        return EncodingUtil.base64Encode(b).replace('+', '-').replace('/', '_').replace('=', '');
    }
}
