---
context_id: api-client-intent
title: API Client Intent
applies_to: [api-client-js, planning]
summary: Purpose, requirements, architecture, and possible future work for the API testing client.
status: draft
---

# Intent: API Client

## Purpose

API test suites often duplicate request setup, retries, diagnostics, assertions,
authentication, and test-data cleanup. Maintain a reusable JavaScript package
that provides these common API-testing capabilities while leaving
application-specific behavior in consuming suites.

## Users

- Engineers writing and maintaining API test suites.
- Teams consuming the package across multiple projects.
- Maintainers responsible for the package and its public API.

## Requirements

Checked items are implemented; unchecked items are ongoing requirements.

### HTTP requests

- [x] Provide an Axios-based client with request methods and full Axios responses.
- [x] Support query parameters, named path parameters, headers, and user-agent.
- [x] Support timeouts, cancellation, and exact expected-status handling.

### Retries

- [x] Retry safe methods after network failures and supported transient statuses.
- [x] Allow retry counts and backoff intervals to be configured.
- [x] Do not retry write methods by default.

### Logging and timing

- [x] Support optional console and file logging and request timing.
- [x] Support opt-in verbose request-body logging.
- [x] Redact common and user-configured sensitive fields and omit headers,
  response bodies, and error messages from client logs.

### Response testing

- [x] Assert status, headers, complete or partial bodies, JSONPath values, and
  JSON Schema.
- [x] Support response-time thresholds and polling with timeout, interval, and
  cancellation controls.

### Configuration and authentication

- [x] Validate API configuration.
- [x] Provide bearer-token, API-key, and OAuth client-credentials helpers.

### Test-data lifecycle

- [x] Provide fixture cleanup scopes and report cleanup failures.
- [x] Provide unique test-data identifiers and factories.

### Compatibility and documentation

- [x] Provide the package as an ES module.
- [ ] Preserve Axios conventions as the package evolves.
- [x] Document current options, defaults, errors, and limitations in the
  package README; keep it updated as behavior changes.

## Constraints

- Keep application-specific endpoints, environment values, resource setup,
  and cleanup in consuming suites.
- Keep credentials out of source control, logs, reports, and test fixtures.
  Request-body logging remains opt-in, with sensitive fields redacted.
- Preserve existing public behavior unless a change is intentional and
  documented.

## Acceptance criteria

- Supported behavior and invalid inputs have focused automated tests.
- Errors and cleanup failures are surfaced rather than silently ignored.
- `npm test` passes and `npm pack --dry-run` contains the intended package
  files without local artifacts.
- README examples and descriptions match the exported API and implementation.

## Current scope boundaries

- Application-specific endpoint catalogs, suites, or domain fixtures.
- A new test runner, scheduling service, browser/UI automation, or centralized
  reporting platform.
- Built-in database integrations, OpenAPI contract validation, load testing,
  or security scanning.
- Direct secret-vault integration or production deployment automation.

## Framework architecture and roadmap

The root [README](../README.md) is the user-facing reference for supported
features, exports, configuration, and examples.

### Repository layout

```text
utils/
  apiClient.js       HTTP client and package exports
  apiConfig.js       environment and client configuration validation
  auth.js            bearer, API-key, and OAuth helpers
  assertResponse.js  response assertions
  testHelpers.js     response-time and polling helpers
  testFixtures.js    fixture cleanup scopes
  testData.js        unique IDs and test-data factories
test/                package unit and integration tests
docs/                project intent and architecture
.github/workflows/   GitHub Actions checks
```

GitHub Actions runs the package tests, uploads reports, and checks package
contents. On pull requests it also runs the external consumer integration
suite against the checked-out library package; it does not publish packages.

### Possible future work

Checked items are existing capabilities; unchecked items are candidates for
future consideration, not commitments or a delivery schedule.

- [x] Support standalone JSON Schema response assertions.
- [ ] Consider OpenAPI request and response validation, including operation
  status, headers, content type, and schema.
- [ ] Consider direct secret-provider integration for a concrete shared use
  case; consumers currently load their own secrets.
- [x] Provide generic fixture cleanup scopes and unique-data factories.
- [ ] Verify fixture isolation against target services before parallel tests;
  endpoint-specific resource setup and cleanup remain in consuming suites.
- [ ] Consider a test-focused profile and clearer timeout, retry, and
  cancellation reporting if consumer suites need them.
- [x] Provide an optional Mochawesome report command.
- [x] Upload CI reports and summarize same-repository pull request results.
- [ ] Consider correlation/request IDs.
- [ ] Publish a public package to [npmjs.com](https://www.npmjs.com/):
  the unscoped `api-client-js` name is already registered. Publishing under
  that name requires ownership of the existing package; otherwise choose an
  available name, such as one scoped to the publisher's npm account. Update
  package metadata and consumer imports if the name changes, and review
  package contents and versioning before the first release.
- [ ] Consider a separate GitHub Actions release workflow using
  [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/),
  with human-controlled releases and no long-lived publishing token.
- [ ] Consider pagination or other specialized helpers when repeated consumer
  needs justify maintaining them.
