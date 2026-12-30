import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert } from 'chai';
import axios from 'axios';
import nock from 'nock';
import { apiClient, assertResponse } from '../utils/apiClient.js';

describe('API client', function () {
    let server;
    let baseURL;
    let calls;
    let retryRequestTimes;

    beforeEach(async function () {
        calls = 0;
        retryRequestTimes = [];
        server = createServer((req, res) => {
            calls += 1;
            if (req.url === '/retry') {
                retryRequestTimes.push(Date.now());
            }
            if (req.url === '/network' && calls === 1) {
                req.socket.destroy();
                return;
            }
            if (req.url === '/timeout' && calls === 1) {
                return;
            }
            if ((req.url === '/retry' && calls < 3) || req.url === '/always-fail') {
                res.writeHead(503).end('unavailable');
                return;
            }
            if (req.url === '/rate-limit' && calls === 1) {
                res.writeHead(429).end('rate limited');
                return;
            }
            if (req.url === '/bad-request') {
                res.writeHead(400).end('bad request');
                return;
            }
            if (req.url === '/created') {
                res.writeHead(201).end('created');
                return;
            }
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({
                    method: req.method,
                    url: req.url,
                    header: req.headers['x-test'],
                    userAgent: req.headers['user-agent'],
                    body: body ? JSON.parse(body) : null
                }));
            });
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        baseURL = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(async function () {
        await new Promise((resolve, reject) => server.close((error) => {
            if (error) reject(error);
            else resolve();
        }));
    });

    function client(options = {}) {
        return apiClient({ baseURL, retryDelay: 0, ...options });
    }

    it('sends each operation and returns the Axios response', async function () {
        const api = client({ headers: { 'X-Test': 'client' } });
        const get = await api.get('/items', { params: { page: 2 } });
        assert.strictEqual(get.status, 200);
        assert.strictEqual(get.data.url, '/items?page=2');
        assert.strictEqual(get.data.header, 'client');

        for (const method of ['post', 'put', 'patch']) {
            const response = await api[method]('/items', { value: method });
            assert.strictEqual(response.data.method, method.toUpperCase());
            assert.deepEqual(response.data.body, { value: method });
        }
        const deleted = await api.delete('/items');
        assert.strictEqual(deleted.data.method, 'DELETE');
        const generic = await api.request({ method: 'get', url: '/items' });
        assert.strictEqual(generic.data.method, 'GET');
    });

    it('retries transient server responses up to the configured limit', async function () {
        const response = await client().get('/retry');
        assert.strictEqual(response.status, 200);
        assert.strictEqual(calls, 3);
    });

    it('uses retry_interval entries as the backoff schedule', async function () {
        await client({ retries: 2, retry_interval: [30, 60] }).get('/retry');
        assert.strictEqual(retryRequestTimes.length, 3);
        assert.isAtLeast(retryRequestTimes[1] - retryRequestTimes[0], 20);
        assert.isAtLeast(retryRequestTimes[2] - retryRequestTimes[1], 50);
    });

    it('retries rate limits and network errors', async function () {
        await client().get('/rate-limit');
        assert.strictEqual(calls, 2);
        calls = 0;
        await client().get('/network');
        assert.strictEqual(calls, 2);
    });

    it('retries request timeouts', async function () {
        const response = await client({ timeout: 100 }).get('/timeout');
        assert.strictEqual(response.status, 200);
        assert.strictEqual(calls, 2);
    });

    it('returns the last error when retries are exhausted', async function () {
        try {
            await client({ retries: 1 }).get('/always-fail');
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(calls, 2);
        }
    });

    it('does not retry non-transient errors', async function () {
        try {
            await client().get('/bad-request');
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 400);
            assert.strictEqual(calls, 1);
        }
    });

    it('does not retry writes unless explicitly enabled', async function () {
        try {
            await client().post('/retry', { value: 1 });
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(calls, 1);
        }
        calls = 0;
        const response = await client({ retryUnsafeMethods: true }).post('/retry', { value: 1 });
        assert.deepEqual(response.data.body, { value: 1 });
        assert.strictEqual(calls, 3);
    });

    it('can disable retries', async function () {
        try {
            await client({ retries: 0 }).get('/always-fail');
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(calls, 1);
        }
    });

    it('applies request headers and forwards Axios options', async function () {
        const api = client({ headers: { 'X-Test': 'default' } });
        const response = await api.post('/items', { message: 'hello' }, {
            headers: { 'X-Test': 'override' },
            params: { page: 2 },
            expectedStatus: 200
        });
        assert.strictEqual(response.data.header, 'override');
        assert.strictEqual(response.data.url, '/items?page=2');
        assert.deepEqual(response.data.body, { message: 'hello' });
        assert.strictEqual((await api.get('/items')).data.header, 'default');
    });

    it('sets a client user agent that can be overridden per request', async function () {
        const api = client({ user_agent: 'api-client-tests/1.0' });
        assert.strictEqual((await api.get('/items')).data.userAgent, 'api-client-tests/1.0');
        assert.strictEqual((await api.get('/items', {
            headers: { 'User-Agent': 'request-specific/1.0' }
        })).data.userAgent, 'request-specific/1.0');
    });

    it('records request timing when enabled', async function () {
        const api = client({ record_timings: true });
        await api.get('/items');

        const [timing] = Object.values(api.timingInformation).flat();
        assert.isDefined(timing);
        assert.strictEqual(timing.method, 'GET');
        assert.strictEqual(timing.status, 200);
        assert.strictEqual(timing.attempts, 1);
        assert.isAtLeast(timing.durationMs, 0);
        assert.include(timing.url, '/items');
    });

    it('logs a redacted JSON request body to console in verbose mode', async function () {
        const consoleLines = [];
        const originalInfo = console.info;
        console.info = (line) => consoleLines.push(line);
        try {
            await client({ verbose: true }).post('/items', {
                apiKey: 'do-not-log',
                note: 'visible in verbose mode'
            });
            const requestLog = JSON.parse(consoleLines[0]);
            assert.strictEqual(requestLog.event, 'request');
            assert.strictEqual(requestLog.data.apiKey, '[REDACTED]');
            assert.strictEqual(requestLog.data.note, 'visible in verbose mode');
            assert.notInclude(consoleLines.join('\n'), 'do-not-log');
        } finally {
            console.info = originalInfo;
        }
    });

    it('substitutes and encodes named path parameters', async function () {
        const response = await client().get('/users/{userId}', {
            pathParams: { userId: 'user/42' },
            params: { active: true }
        });
        assert.strictEqual(response.data.url, '/users/user%2F42?active=true');

        try {
            await client().get('/users/{userId}');
            assert.fail('Expected a missing path parameter to fail');
        } catch (error) {
            assert.instanceOf(error, TypeError);
            assert.strictEqual(calls, 1);
        }
    });

    it('asserts response status, headers, body paths, and JSON schema', function () {
        const response = {
            status: 201,
            headers: { 'content-type': 'application/json' },
            data: { id: 7, user: { name: 'Mina' } }
        };
        const schema = {
            type: 'object',
            required: ['id', 'user'],
            properties: {
                id: { type: 'integer' },
                user: {
                    type: 'object',
                    required: ['name'],
                    properties: { name: { type: 'string' } }
                }
            }
        };

        assert.strictEqual(assertResponse(response, {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
            jsonPath: { '$.user.name': 'Mina' },
            schema
        }), response);
        assert.throws(() => assertResponse(response, {
            schema: { type: 'string' }
        }), /does not match schema/);
    });

    it('can use Nock to mock an API without a live service', async function () {
        const baseURL = 'http://127.0.0.1:43129';
        const mock = nock(baseURL).get('/mocked').reply(200, { source: 'mock' });
        try {
            const response = await apiClient({ baseURL }).get('/mocked');
            assert.deepEqual(response.data, { source: 'mock' });
            mock.done();
        } finally {
            nock.cleanAll();
        }
    });

    it('logs verbose request bodies with secret redaction and timing', async function () {
        const directory = await mkdtemp(join(tmpdir(), 'api-client-'));
        const logFile = join(directory, 'logs', 'api-client.jsonl');
        const consoleLines = [];
        const originalInfo = console.info;
        console.info = (line) => consoleLines.push(line);
        try {
            const api = client({
                logging: { console: true, file: logFile },
                verbose: true,
                record_timings: true
            });
            await api.post('/users/{access_token}', {
                password: 'body-secret',
                note: 'hello'
            }, {
                pathParams: { access_token: 'path-secret' },
                params: { access_token: 'query-secret', page: 2 }
            });

            const fileLines = (await readFile(logFile, 'utf8')).trim().split('\n');
            assert.lengthOf(fileLines, 3);
            assert.deepEqual(fileLines, consoleLines);
            const records = fileLines.map((line) => JSON.parse(line));
            assert.deepEqual(records.map((record) => record.event), ['request', 'response', 'timing']);
            assert.include(records[0].url, 'access_token=%5BREDACTED%5D');
            assert.include(records[0].url, 'page=2');
            assert.strictEqual(records[0].data.password, '[REDACTED]');
            assert.strictEqual(records[0].data.note, 'hello');
            assert.isNumber(records[1].durationMs);
            assert.strictEqual(records[1].status, 200);
            assert.notInclude(fileLines.join('\n'), 'path-secret');
            assert.notInclude(fileLines.join('\n'), 'query-secret');
            assert.notInclude(fileLines.join('\n'), 'body-secret');
            assert.lengthOf(Object.values(api.timingInformation).flat(), 1);
        } finally {
            console.info = originalInfo;
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('overrides retries per request without changing client defaults', async function () {
        const api = client({ retries: 0, retryDelay: 10000 });
        const response = await api.get('/retry', { retries: 2, retryDelay: 0 });
        assert.strictEqual(response.status, 200);
        assert.strictEqual(calls, 3);
        calls = 0;
        try {
            await api.get('/always-fail');
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(calls, 1);
        }
    });

    it('allows per-request write retry opt-in and opt-out', async function () {
        const api = client();
        await api.post('/retry', { value: 1 }, { retryUnsafeMethods: true });
        assert.strictEqual(calls, 3);
        calls = 0;
        try {
            await client({ retryUnsafeMethods: true }).post('/retry', {}, {
                retryUnsafeMethods: false
            });
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(calls, 1);
        }
    });

    it('applies a per-request timeout', async function () {
        const response = await client({ timeout: 10000 }).get('/timeout', { timeout: 100 });
        assert.strictEqual(response.status, 200);
        assert.strictEqual(calls, 2);
    });

    it('accepts expected success and error statuses', async function () {
        assert.strictEqual((await client().post('/created', {}, { expectedStatus: 201 })).status, 201);
        assert.strictEqual((await client().get('/bad-request', { expectedStatus: 400 })).status, 400);
        calls = 0;
        assert.strictEqual((await client().get('/always-fail', { expectedStatus: 503 })).status, 503);
        assert.strictEqual(calls, 1);
    });

    it('reports an unexpected status after applicable retries', async function () {
        try {
            await client({ retries: 1 }).get('/always-fail', { expectedStatus: 200 });
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.isTrue(axios.isAxiosError(error));
            assert.strictEqual(error.response?.status, 503);
            assert.strictEqual(error.message, 'Expected HTTP status 200, received 503');
            assert.strictEqual(calls, 2);
        }
        try {
            await client().get('/created', { expectedStatus: 200 });
            assert.fail('Expected request to fail');
        } catch (error) {
            assert.strictEqual(error.response?.status, 201);
            assert.strictEqual(error.message, 'Expected HTTP status 200, received 201');
        }
    });

    it('rejects invalid per-request options', async function () {
        const api = client();
        for (const options of [
            { retries: -1 },
            { retryDelay: -1 },
            { retry_interval: [-1] },
            { timeout: -1 },
            { retryUnsafeMethods: 'yes' },
            { expectedStatus: 99 },
            { expectedStatus: 200, validateStatus: () => true }
        ]) {
            try {
                await api.get('/items', options);
                assert.fail('Expected invalid options to fail');
            } catch (error) {
                assert.instanceOf(error,
                    options.validateStatus || options.retryUnsafeMethods ? TypeError : RangeError);
            }
        }
        assert.strictEqual(calls, 0);
    });

    it('stops waiting when a request is canceled', async function () {
        const controller = new AbortController();
        const api = client({ retryDelay: 10000 });
        const request = api.get('/always-fail', { signal: controller.signal });
        setTimeout(() => controller.abort(), 50);
        try {
            await request;
            assert.fail('Expected request to be canceled');
        } catch (error) {
            assert.isTrue(axios.isCancel(error));
            assert.strictEqual(calls, 1);
        }
    });

    it('rejects invalid retry settings', function () {
        assert.throws(() => client({ retries: -1 }), RangeError);
        assert.throws(() => client({ retries: 1.5 }), RangeError);
        assert.throws(() => client({ retryDelay: Infinity }), RangeError);
        assert.throws(() => client({ retry_interval: [Infinity] }), RangeError);
        assert.throws(() => client({ retry_interval: 100 }), TypeError);
        assert.throws(() => client({ timeout: -1 }), RangeError);
        assert.throws(() => client({ retryUnsafeMethods: 'yes' }), TypeError);
    });
});
