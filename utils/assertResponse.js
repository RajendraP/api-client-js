import assert from 'node:assert/strict';
import { AssertionError } from 'node:assert';
import { inspect, isDeepStrictEqual } from 'node:util';
import Ajv from 'ajv';
import { JSONPath } from 'jsonpath-plus';

const ajv = new Ajv({ allErrors: true });
const supportedExpectations = new Set([
    'status',
    'headers',
    'body',
    'bodyContains',
    'jsonPath',
    'schema'
]);

function assertEqual(actual, expected, message) {
    if (!isDeepStrictEqual(actual, expected)) {
        throw new AssertionError({
            message: `${message}\nExpected: ${inspect(expected)}\nActual: ${inspect(actual)}`,
            actual,
            expected,
            operator: 'deepStrictEqual'
        });
    }
}

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function assertContains(actual, expected, path = '$') {
    if (!isPlainObject(expected)) {
        assertEqual(actual, expected, `Unexpected response value at ${path}`);
        return;
    }
    if (!isPlainObject(actual)) {
        assertEqual(actual, expected, `Expected an object at ${path}`);
        return;
    }
    for (const [key, expectedValue] of Object.entries(expected)) {
        const childPath = /^[A-Za-z_$][\w$]*$/.test(key)
            ? `${path}.${key}`
            : `${path}[${JSON.stringify(key)}]`;
        if (!Object.hasOwn(actual, key)) {
            throw new AssertionError({
                message: `Missing response value at ${childPath}\nExpected: ${inspect(expectedValue)}\nActual: <missing>`,
                actual: undefined,
                expected: expectedValue,
                operator: 'hasOwn'
            });
        }
        assertContains(actual[key], expectedValue, childPath);
    }
}

function getHeader(headers, name) {
    if (typeof headers?.get === 'function') {
        return headers.get(name);
    }

    const headerName = Object.keys(headers || {}).find(
        (key) => key.toLowerCase() === name.toLowerCase()
    );
    return headerName === undefined ? undefined : headers[headerName];
}

export function assertResponse(response, expectations = {}) {
    if (!response || typeof response !== 'object') {
        throw new TypeError('response must be an object');
    }
    if (!expectations || typeof expectations !== 'object' || Array.isArray(expectations)) {
        throw new TypeError('expectations must be an object');
    }

    const unsupported = Object.keys(expectations).find(
        (key) => !supportedExpectations.has(key)
    );
    if (unsupported) {
        throw new TypeError(`Unsupported response expectation: ${unsupported}`);
    }
    if (Object.keys(expectations).length === 0) {
        throw new TypeError('At least one response expectation is required');
    }

    if (Object.hasOwn(expectations, 'status')) {
        assertEqual(response.status, expectations.status, 'Unexpected HTTP status');
    }

    if (Object.hasOwn(expectations, 'headers')) {
        const { headers } = expectations;
        if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
            throw new TypeError('expected headers must be an object');
        }
        for (const [name, expectedValue] of Object.entries(headers)) {
            assertEqual(
                getHeader(response.headers, name),
                expectedValue,
                `Unexpected response header: ${name}`
            );
        }
    }

    if (Object.hasOwn(expectations, 'body')) {
        assertEqual(response.data, expectations.body, 'Unexpected response body');
    }

    if (Object.hasOwn(expectations, 'bodyContains')) {
        assertContains(response.data, expectations.bodyContains);
    }

    if (Object.hasOwn(expectations, 'jsonPath')) {
        const { jsonPath } = expectations;
        if (!jsonPath || typeof jsonPath !== 'object' || Array.isArray(jsonPath)) {
            throw new TypeError('jsonPath expectations must be an object');
        }
        for (const [path, expectedValue] of Object.entries(jsonPath)) {
            const actualValue = JSONPath({
                path,
                json: response.data,
                wrap: false,
                eval: 'safe'
            });
            assertEqual(
                actualValue,
                expectedValue,
                `Unexpected response value at JSONPath ${path}`
            );
        }
    }

    if (Object.hasOwn(expectations, 'schema')) {
        const validate = ajv.compile(expectations.schema);
        if (!validate(response.data)) {
            assert.fail(`Response body does not match schema: ${ajv.errorsText(validate.errors)}`);
        }
    }

    return response;
}
