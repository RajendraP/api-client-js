# api-client-js

A small Axios-based HTTP client and set of reusable helpers for API test
suites. The package uses ES modules and returns Axios responses.

**npm publishing:** The unscoped name `api-client-js` is already registered
on npm. Publishing under that name requires ownership of the existing package.
Otherwise, choose an available name, such as a package scoped to your npm
account, and update the package metadata and imports before publishing.

## Features

| Public API | Features |
| --- | --- |
| `apiClient` | Axios request methods, path/query parameters, headers, user-agent, timeouts, cancellation, configurable retries/backoff, `expectedStatus`, logging, and timing |
| `assertResponse` | Status, headers, exact/partial body, JSONPath, and JSON Schema assertions |
| `assertResponseTime`, `pollUntil`, `PollTimeoutError` | Response-time thresholds, eventual-consistency polling, abort support, and explicit timeout errors |
| `loadApiConfig`, `validateApiConfig` | Environment-based configuration loading and validation |
| `bearerAuth`, `apiKeyAuth`, `createOAuthTokenProvider` | Bearer/API-key config and cached OAuth client-credentials tokens |
| `createFixtureScope`, `withFixtureScope` | Manual or scoped cleanup with reverse-order execution and error reporting |
| `createUniqueId`, `createTestDataFactory` | UUID-based unique IDs and reusable test-data factories |

## Install from this repository

From the library directory, create a package archive:

```bash
npm pack
```

Then install the archive in a consuming project, using its path and the
filename printed by `npm pack`:

```bash
npm install /path/to/api-client-js-1.0.0.tgz
```

Rebuild and reinstall the archive after changing the library.

## Quick start

```js
import { apiClient } from 'api-client-js';

const api = apiClient({
    baseURL: 'https://api.example.com',
    timeout: 10000,
    retries: 2,
    retry_interval: [100, 250]
});

const response = await api.get('/users/{userId}', {
    pathParams: { userId: 42 },
    params: { include: 'projects' }
});

console.log(response.status, response.data);
```

The client provides `get(url, config)`, `post(url, data, config)`,
`put(url, data, config)`, `patch(url, data, config)`, `delete(url, config)`,
and `request(config)`. Request configuration follows Axios conventions,
including `headers`, `params`, `signal`, and request-specific overrides for
the options identified below. The `user_agent` client option sets the default `User-Agent`
header; request headers can override it. Path placeholders use `{name}` with
`pathParams`; values are URI-encoded, and missing or unused parameters are
rejected.

### Client options

Pass these to `apiClient(options)`. Durations are in milliseconds.

| Option | Default | Description |
| --- | --- | --- |
| `baseURL` | Axios default | Base URL for relative requests. The client itself does not validate it; use `validateApiConfig` when validation is required. |
| `headers` | Axios defaults | Default request headers. |
| `timeout` | `10000` | Per-attempt timeout; `0` disables it. Must be non-negative and finite. |
| `retries` | `2` | Maximum retries after the first attempt; a non-negative safe integer. |
| `retry_interval` | `undefined` | Array of non-negative finite retry delays, or `null` for immediate retries. Takes precedence over `retryDelay`. |
| `retryDelay` | `0` | Initial exponential retry delay when `retry_interval` is undefined; non-negative and finite. |
| `retryUnsafeMethods` | `false` | Allow retries for methods other than GET, HEAD, and OPTIONS. |
| `user_agent` | unset | Non-empty default `User-Agent` header. |
| `logging` | unset | `false` or an object with `console`, `file`, and `redactKeys`; see [Logging and timing](#logging-and-timing). |
| `verbose` | `false` | Include sanitized request bodies in logs. |
| `record_timings` | `false` | Retain end-to-end timings on the client. |

`timeout`, `retries`, `retry_interval`, `retryDelay`, `retryUnsafeMethods`,
`verbose`, and `record_timings` can be overridden per request. `baseURL` and
`headers` can also be supplied as Axios request options; `logging` and
`user_agent` are client options. `pathParams` and `expectedStatus` are
request-only options. Other Axios request options are forwarded to Axios;
see the [Axios request config reference](https://axios-http.com/docs/req_config).

## Retries and expected status

By default, GET, HEAD, and OPTIONS requests retry up to two times after network
errors, timeouts, or HTTP 429, 500, 502, 503, and 504. Retries happen
immediately unless a delay schedule is provided:

```js
const api = apiClient({
    retries: 3,
    retry_interval: [100, 250, 500]
});
```

`retry_interval` lists the delay in milliseconds before each retry; omitted
entries retry immediately. `null` means no backoff. The legacy `retryDelay`
option applies exponential backoff when `retry_interval` is omitted. Set
`retries: 0` to disable retries. Write methods are not retried unless
`retryUnsafeMethods: true` is set; only enable that when repeating the request
is safe for the API, such as when using an idempotency key. Retried request
bodies must be replayable; consumed streams cannot safely be retried. A
`validateStatus` that accepts a response prevents a retry for that response.
The retryable status-code list is fixed and cannot currently be configured.

Set request option `expectedStatus` to accept one exact HTTP status, including
a non-2xx status. It must be an integer from 100 through 599. An accepted
expected status is returned without retrying. An unexpected retryable status
can be retried; after retries, the Axios error retains `error.response` and
reports expected and actual status. Do not combine `expectedStatus` with
Axios `validateStatus`. Without it, Axios status handling applies.

Invalid client or request options throw `TypeError` or `RangeError`; request
failures reject with the last Axios error, including cancellation errors.
Timeout applies separately to each attempt, not to the total retry sequence.

## Logging and timing

Logging can write JSON-lines records to the console, a file, or both:

```js
const api = apiClient({
    baseURL: 'https://api.example.com',
    logging: {
        console: true,
        file: 'logs/api-client.jsonl',
        redactKeys: ['customerReference']
    },
    record_timings: true
});
```

When logging is enabled, each attempt records a request followed by a response
or error. Response and error records include status when available and
`durationMs`. Timing records
include total duration and attempt count; `api.timingInformation` retains them
grouped by redacted URL, including when logging is disabled. A `timing` event
is also logged when timing and logging are enabled. Without a `logging` option,
`verbose: true` enables console events and includes sanitized request bodies.
Explicit `logging: false` disables logging, even with `verbose: true`.

The `logging` object requires `console: true`, a non-empty `file` path, or
both. `console` defaults to `false` and `redactKeys` defaults to an empty
array of strings. File-write errors propagate to the caller; files are
appended to, but rotation and retention are not provided.
An error writing a log can cause a request to reject even if the server
responded successfully.

Headers, response bodies, and error messages are not logged. Common credential
keys in URL query parameters, named path parameters, and JSON bodies are
redacted; `redactKeys` adds case-insensitive exact names to redact.
Other JSON body fields may still contain sensitive data, so enable `verbose`
only when request data is safe to log. Binary, stream, form, and non-JSON
string bodies are omitted. File logging creates missing parent directories.
Avoid putting sensitive values in literal URL paths or fragments, which are
not automatically redacted.
Redaction applies to the client's log records, not arbitrary Axios errors,
assertion failures, or reports; avoid printing those without separate sanitizing.

## Response assertions and helpers

`assertResponse` checks status, headers, exact or partial body values,
JSONPath values, and JSON Schema:

```js
import { assertResponse } from 'api-client-js';

assertResponse(response, {
    status: 200,
    bodyContains: { user: { id: 42 } },
    jsonPath: { '$.items[0].name': 'Example' }
});
```

`body` checks the complete response body; `bodyContains` checks supplied
nested object properties. Arrays are compared exactly. Assertion errors show
expected and actual values. Header names are case-insensitive. Schema validation
uses Ajv. At least one expectation is required; unknown expectations and
invalid inputs throw `TypeError`, while mismatches throw `AssertionError`.
JSON Schema assertions do not validate an OpenAPI contract.

`assertResponseTime(operation, { maxDurationMs })` returns the response and
measured duration or throws if the limit is exceeded. `pollUntil(operation,
options)` repeats an operation until its `until` predicate succeeds or the
timeout expires. It accepts `intervalMs`, `timeoutMs`, `retryOnError`, and an
optional `AbortSignal`; errors are not retried unless explicitly accepted.
`until` defaults to `Boolean`, `intervalMs` to `100`, and `timeoutMs` to
`5000`. The operation receives an abort signal that is aborted on timeout or
external cancellation; the operation must honor it to stop its own work.
Timeouts reject with `PollTimeoutError`, which exposes `timeoutMs` and
`attempts`; external cancellation rejects with an error named `AbortError`.
`assertResponseTime` requires a non-negative finite `maxDurationMs` and throws
an `AssertionError` when exceeded. Operation errors propagate.

## Configuration and authentication

`loadApiConfig` reads a base URL, timeout, and retry count from environment
variables; `validateApiConfig` validates an assembled config. Both reject
missing required values, invalid base URLs, and embedded URL credentials.
These helpers do not load `.env` files:

```js
import 'dotenv/config';
import { apiClient, loadApiConfig } from 'api-client-js';

const config = loadApiConfig({
    baseUrlKey: 'STAGING_API_BASE_URL',
    requiredEnv: ['STAGING_API_BASE_URL', 'API_TOKEN'],
    defaults: { timeout: 5000, retries: 0 }
});
const api = apiClient(config);
```

`loadApiConfig` defaults to `process.env`, keys `API_BASE_URL`,
`API_TIMEOUT_MS`, and `API_RETRIES`, `requiredEnv: [baseUrlKey]`, and
`defaults: {}`. Supply `env`, `baseUrlKey`, `timeoutKey`, `retriesKey`,
`requiredEnv`, or `defaults` to change those values. The base URL environment
variable is required even if omitted from `requiredEnv`; environment values
override corresponding defaults. `validateApiConfig(config, { required })`
defaults to requiring `baseURL` and returns a shallow copy. It validates
`baseURL`, `timeout`, and `retries`, not every client option. Missing
configuration throws `Error`; malformed types or ranges throw `TypeError` or
`RangeError`. If using `import 'dotenv/config'` in a consuming project,
install `dotenv` there as a direct dependency.

`bearerAuth(token)` and `apiKeyAuth({ name, value, location })` return Axios
request config fragments. API keys can be placed in a header (the default) or
query parameter (`location: 'query'`); names and values must be non-empty
strings without line breaks. `createOAuthTokenProvider` supports the OAuth
client-credentials grant, caches tokens until near expiry, and exposes
`getToken`, `getAuthConfig`, and `invalidate`. The token endpoint must use
HTTPS, except for localhost in development. Keep credentials in environment
variables or an approved secret manager; this package has no vault
integration.

The OAuth provider requires `tokenUrl`, `clientId`, and `clientSecret`; optional
`scope` and `audience` are sent in the token request. `timeout` defaults to
`10000` ms and `clockSkewMs` to `30000` ms. Tokens with no usable expiry, or
with a lifetime no longer than the skew, are not cached. Concurrent requests
share an in-flight token request. `getToken({ forceRefresh: true })` and
`getAuthConfig({ forceRefresh: true })` bypass the cache, while `invalidate()`
clears it. Invalid settings throw `TypeError` or `RangeError`; failed token
requests reject, and a response without an access token or with a non-bearer
token type throws an error. OAuth Axios error config has auth credentials and
the Authorization header redacted, but callers must still handle errors and
reports carefully.

## Fixtures and test data

`createTestDataFactory` generates fresh UUID-backed test data, and
`createUniqueId(prefix)` creates a UUID-based identifier directly.
`withFixtureScope` runs registered cleanups in reverse order, including when
setup or test code fails. Cleanup failures are reported; when both the test and
cleanup fail, an `AggregateError` retains both failures. The helpers do not
create or delete application data themselves; the suite supplies setup and
cleanup operations. Use a separate fixture scope per test for isolation.
`createFixtureScope` is available for manual integration with runner hooks;
register cleanups with `addCleanup` or track resources with `track`, then call
`cleanup`. Cleanup runs once, even if called repeatedly; registering more
cleanups after closure throws.

`createUniqueId(prefix)` defaults to `test`. `createTestDataFactory(createData,
{ idField, prefix })` defaults to `idField: 'id'` and `prefix: 'test'`.
Its returned function accepts an overrides object; an override for the ID
field replaces the generated ID. The callback must return an object. Invalid
arguments throw `TypeError`.

## Testing this package

```bash
npm test
npm run test:report
```

The report command writes HTML and JSON output to `reports/`. Tests use Nock
for isolated HTTP mocks and local-server integration tests; the consumer
project does not need a live service for the package's unit tests.

Mocha's `glob` and `minimatch` dependencies are temporarily overridden to
patched major versions; revisit these overrides when Mocha updates its
dependency ranges.

GitHub Actions runs tests on Node.js 22 and 24 and retains each run's HTML and
JSON reports as artifacts for seven days. Pull requests also run the offline
integration suite from the `main` branch of
[api-client-js-tests](https://github.com/RajendraP/api-client-js-tests),
installing a package archive built from the library revision being checked.
For pull requests from the same
repository, it creates or updates a comment with results and report links.
Forked pull requests still run checks and upload reports, but do not receive
the automated comment. Treat reports as potentially sensitive test artifacts.

## Further documentation

- [Project intent, architecture, and roadmap](docs/intent.md)
