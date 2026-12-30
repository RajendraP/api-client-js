import { assert } from 'chai';
import axios from 'axios';
import nock from 'nock';
import {
    apiKeyAuth,
    bearerAuth,
    createOAuthTokenProvider,
    loadApiConfig,
    validateApiConfig
} from '../utils/apiClient.js';

describe('API configuration and authentication helpers', function () {
    afterEach(function () {
        nock.cleanAll();
    });

    it('loads environment-specific settings and validates required values', function () {
        const config = loadApiConfig({
            env: {
                STAGING_API_URL: 'https://staging.example.test/v1',
                API_TIMEOUT_MS: '2500',
                API_RETRIES: '3',
                STAGING_API_KEY: 'secret'
            },
            baseUrlKey: 'STAGING_API_URL',
            requiredEnv: ['STAGING_API_URL', 'STAGING_API_KEY'],
            defaults: { headers: { Accept: 'application/json' } }
        });

        assert.strictEqual(config.baseURL, 'https://staging.example.test/v1');
        assert.strictEqual(config.timeout, 2500);
        assert.strictEqual(config.retries, 3);
        assert.deepEqual(config.headers, { Accept: 'application/json' });
        assert.throws(() => loadApiConfig({ env: {} }), /API_BASE_URL/);
        assert.throws(() => validateApiConfig({
            baseURL: 'https://user:password@example.test'
        }), /must not contain credentials/);
    });

    it('creates bearer and API-key request config without logging credentials', function () {
        assert.deepEqual(bearerAuth('token-value'), {
            headers: { Authorization: 'Bearer token-value' }
        });
        assert.deepEqual(apiKeyAuth({ name: 'X-API-Key', value: 'key-value' }), {
            headers: { 'X-API-Key': 'key-value' }
        });
        assert.deepEqual(apiKeyAuth({
            name: 'api_key',
            value: 'key-value',
            location: 'query'
        }), {
            params: { api_key: 'key-value' }
        });
        assert.throws(() => bearerAuth('bad\nvalue'), /without line breaks/);
        assert.throws(() => apiKeyAuth({ name: 'bad header', value: 'value' }), /header name/);
    });

    it('caches OAuth tokens and refreshes on request', async function () {
        const tokenBody = 'grant_type=client_credentials&scope=read%3Aapi';
        const tokenEndpoint = nock('https://auth.example.test')
            .post('/oauth/token', tokenBody)
            .basicAuth({ user: 'client-id', pass: 'client-secret' })
            .reply(200, {
                access_token: 'first-token',
                token_type: 'Bearer',
                expires_in: 3600
            })
            .post('/oauth/token', tokenBody)
            .basicAuth({ user: 'client-id', pass: 'client-secret' })
            .reply(200, {
                access_token: 'refreshed-token',
                token_type: 'Bearer',
                expires_in: 3600
            });
        const provider = createOAuthTokenProvider({
            tokenUrl: 'https://auth.example.test/oauth/token',
            clientId: 'client-id',
            clientSecret: 'client-secret',
            scope: 'read:api'
        });

        const [first, cached] = await Promise.all([
            provider.getToken(),
            provider.getToken()
        ]);
        assert.strictEqual(first, 'first-token');
        assert.strictEqual(cached, 'first-token');
        const auth = await provider.getAuthConfig({ forceRefresh: true });
        assert.deepEqual(auth, { headers: { Authorization: 'Bearer refreshed-token' } });
        tokenEndpoint.done();

        provider.invalidate();
        assert.throws(() => createOAuthTokenProvider({
            tokenUrl: 'http://remote.example.test/oauth/token',
            clientId: 'client-id',
            clientSecret: 'client-secret'
        }), /HTTPS/);
    });

    it('redacts OAuth credentials from Axios failures', async function () {
        const tokenEndpoint = nock('https://auth.example.test')
            .post('/oauth/token')
            .reply(401, { error: 'invalid_client' });
        const provider = createOAuthTokenProvider({
            tokenUrl: 'https://auth.example.test/oauth/token',
            clientId: 'private-client-id',
            clientSecret: 'private-client-secret'
        });

        try {
            await provider.getToken();
            assert.fail('Expected token acquisition to fail');
        } catch (error) {
            assert.isTrue(axios.isAxiosError(error));
            const serializedError = JSON.stringify(error.toJSON());
            assert.notInclude(serializedError, 'private-client-id');
            assert.notInclude(serializedError, 'private-client-secret');
            assert.include(serializedError, '[REDACTED]');
        }
        tokenEndpoint.done();
    });
});
