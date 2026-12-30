import axios from 'axios';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

const retryableStatuses = new Set([429, 500, 502, 503, 504]);
const safeMethods = new Set(['get', 'head', 'options']);
const maxDelay = 2147483647;
const sensitiveKeyPattern = /(?:auth|token|password|passwd|secret|api[_-]?key|access[_-]?key|client[_-]?secret|credential|private[_-]?key)/i;

function isSensitiveKey(key, redactKeys) {
    return sensitiveKeyPattern.test(key)
        || redactKeys.some((redactKey) => redactKey.toLowerCase() === key.toLowerCase());
}

function resolvePathParams(url, pathParams, redactKeys) {
    const placeholders = [...url.matchAll(/\{([^{}]+)\}/g)];
    if (pathParams === undefined) {
        if (placeholders.length > 0) {
            throw new TypeError('pathParams is required for URL path templates');
        }
        return { url, logUrl: url };
    }
    if (!pathParams || typeof pathParams !== 'object' || Array.isArray(pathParams)) {
        throw new TypeError('pathParams must be an object');
    }

    const usedParams = new Set();
    const replacePlaceholder = (placeholder, key) => {
        if (!Object.hasOwn(pathParams, key)) {
            throw new TypeError(`Missing path parameter: ${key}`);
        }
        const value = pathParams[key];
        if (value === undefined || value === null) {
            throw new TypeError(`Path parameter ${key} must not be null or undefined`);
        }
        usedParams.add(key);
        return encodeURIComponent(String(value));
    };
    const resolvedUrl = url.replace(/\{([^{}]+)\}/g, replacePlaceholder);
    const unusedParams = Object.keys(pathParams).filter((key) => !usedParams.has(key));
    if (unusedParams.length > 0) {
        throw new TypeError(`Unused path parameter: ${unusedParams[0]}`);
    }
    const logUrl = url.replace(/\{([^{}]+)\}/g, (placeholder, key) => (
        isSensitiveKey(key, redactKeys) ? '[REDACTED]' : replacePlaceholder(placeholder, key)
    ));
    return { url: resolvedUrl, logUrl };
}

function redactUrl(url, redactKeys) {
    try {
        const parsed = new URL(url, 'http://api-client.invalid');
        parsed.username = '';
        parsed.password = '';
        for (const key of new Set(parsed.searchParams.keys())) {
            if (isSensitiveKey(key, redactKeys)) {
                parsed.searchParams.set(key, '[REDACTED]');
            }
        }
        return parsed.origin === 'http://api-client.invalid'
            ? `${parsed.pathname}${parsed.search}${parsed.hash}`
            : parsed.toString();
    } catch {
        return '[unparseable URL]';
    }
}

function redactValue(value, redactKeys, seen = new WeakSet()) {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        return '[binary payload omitted]';
    }
    if (typeof value.pipe === 'function' || typeof value.getReader === 'function'
        || Object.prototype.toString.call(value) === '[object FormData]') {
        return '[stream or form payload omitted]';
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (seen.has(value)) {
        return '[Circular]';
    }
    seen.add(value);
    if (Array.isArray(value)) {
        const redactedArray = value.map((item) => redactValue(item, redactKeys, seen));
        seen.delete(value);
        return redactedArray;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        seen.delete(value);
        return '[non-JSON payload omitted]';
    }

    const redactedObject = {};
    for (const [key, item] of Object.entries(value)) {
        redactedObject[key] = isSensitiveKey(key, redactKeys)
            ? '[REDACTED]'
            : redactValue(item, redactKeys, seen);
    }
    seen.delete(value);
    return redactedObject;
}

function redactBody(body, redactKeys) {
    if (typeof body !== 'string') {
        return redactValue(body, redactKeys);
    }
    try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed === 'object') {
            return redactValue(parsed, redactKeys);
        }
    } catch {
        return '[non-JSON string body omitted]';
    }
    return '[non-JSON string body omitted]';
}

function createLogWriter(logging) {
    if (logging === undefined || logging === false) {
        return null;
    }
    if (!logging || typeof logging !== 'object' || Array.isArray(logging)) {
        throw new TypeError('logging must be an object');
    }

    const { console: consoleEnabled = false, file, redactKeys = [] } = logging;
    if (typeof consoleEnabled !== 'boolean') {
        throw new TypeError('logging.console must be a boolean');
    }
    if (file !== undefined && (typeof file !== 'string' || file.trim() === '')) {
        throw new TypeError('logging.file must be a non-empty path');
    }
    if (!consoleEnabled && file === undefined) {
        throw new TypeError('logging must enable console, file, or both');
    }
    if (!Array.isArray(redactKeys) || redactKeys.some((key) => typeof key !== 'string')) {
        throw new TypeError('logging.redactKeys must be an array of strings');
    }

    return async (record) => {
        const line = JSON.stringify({ timestamp: new Date().toISOString(), ...record });
        if (consoleEnabled) {
            console.info(line);
        }
        if (file !== undefined) {
            await mkdir(dirname(file), { recursive: true });
            await appendFile(file, `${line}\n`, 'utf8');
        }
    };
}

function validateOptions({ retries, retryDelay, timeout, retryUnsafeMethods }) {
    if (!Number.isSafeInteger(retries) || retries < 0) {
        throw new RangeError('retries must be a non-negative safe integer');
    }
    if (!Number.isFinite(retryDelay) || retryDelay < 0) {
        throw new RangeError('retryDelay must be a non-negative finite number');
    }
    if (!Number.isFinite(timeout) || timeout < 0) {
        throw new RangeError('timeout must be a non-negative finite number');
    }
    if (typeof retryUnsafeMethods !== 'boolean') {
        throw new TypeError('retryUnsafeMethods must be a boolean');
    }
}

function validateRetryInterval(retryInterval) {
    if (retryInterval === undefined || retryInterval === null) {
        return;
    }
    if (!Array.isArray(retryInterval)) {
        throw new TypeError('retry_interval must be an array or null');
    }
    if (retryInterval.some((delay) => !Number.isFinite(delay) || delay < 0)) {
        throw new RangeError('retry_interval values must be non-negative finite numbers');
    }
}

function waitForRetry(delay, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new axios.CanceledError('Request canceled'));
            return;
        }

        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, delay);
        function onAbort() {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            reject(new axios.CanceledError('Request canceled'));
        }
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export function apiClient({
    baseURL,
    headers,
    timeout = 10000,
    retries = 2,
    retryDelay = 0,
    retry_interval,
    retryUnsafeMethods = false,
    logging,
    user_agent,
    verbose = false,
    record_timings = false
} = {}) {
    validateOptions({ retries, retryDelay, timeout, retryUnsafeMethods });
    validateRetryInterval(retry_interval);
    if (typeof verbose !== 'boolean') {
        throw new TypeError('verbose must be a boolean');
    }
    if (typeof record_timings !== 'boolean') {
        throw new TypeError('record_timings must be a boolean');
    }
    if (user_agent !== undefined && (typeof user_agent !== 'string' || user_agent.trim() === '')) {
        throw new TypeError('user_agent must be a non-empty string');
    }

    const clientHeaders = user_agent === undefined
        ? headers
        : axios.AxiosHeaders.concat(headers, { 'User-Agent': user_agent });
    const client = axios.create({ baseURL, headers: clientHeaders, timeout });
    const writeLog = createLogWriter(logging);
    const verboseConsoleLog = logging === undefined
        ? createLogWriter({ console: true })
        : null;
    const redactKeys = logging?.redactKeys || [];
    const timingInformation = {};

    async function request({
        retries: requestRetries = retries,
        retryDelay: requestRetryDelay = retryDelay,
        retry_interval: requestRetryInterval = retry_interval,
        retryUnsafeMethods: requestRetryUnsafeMethods = retryUnsafeMethods,
        verbose: requestVerbose = verbose,
        record_timings: requestRecordTimings = record_timings,
        expectedStatus,
        pathParams,
        ...config
    }) {
        validateOptions({
            retries: requestRetries,
            retryDelay: requestRetryDelay,
            timeout: config.timeout === undefined ? timeout : config.timeout,
            retryUnsafeMethods: requestRetryUnsafeMethods
        });
        validateRetryInterval(requestRetryInterval);
        if (typeof requestVerbose !== 'boolean') {
            throw new TypeError('verbose must be a boolean');
        }
        if (typeof requestRecordTimings !== 'boolean') {
            throw new TypeError('record_timings must be a boolean');
        }
        const requestWriteLog = writeLog || (requestVerbose ? verboseConsoleLog : null);
        if (expectedStatus !== undefined) {
            if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
                throw new RangeError('expectedStatus must be an HTTP status code from 100 to 599');
            }
            if (config.validateStatus !== undefined) {
                throw new TypeError('expectedStatus cannot be combined with validateStatus');
            }
            config.validateStatus = (status) => status === expectedStatus;
        }

        let logUrl = config.url;
        if (pathParams !== undefined || (typeof config.url === 'string' && /\{[^{}]+\}/.test(config.url))) {
            if (typeof config.url !== 'string') {
                throw new TypeError('url must be a string when using pathParams');
            }
            const resolved = resolvePathParams(config.url, pathParams, redactKeys);
            config.url = resolved.url;
            logUrl = resolved.logUrl;
        }

        const method = (config.method || 'get').toLowerCase();
        const requestUrl = requestWriteLog || requestRecordTimings
            ? redactUrl(client.getUri({ ...config, url: logUrl }), redactKeys)
            : undefined;
        let attempt = 0;
        let attemptCount = 0;
        let finalStatus = 'FAIL';
        const timingStartedAt = performance.now();
        const startedAt = new Date().toISOString();

        try {
            while (true) {
                const attemptNumber = attempt + 1;
                attemptCount = attemptNumber;
                if (requestWriteLog) {
                    const requestLog = {
                        event: 'request',
                        method: method.toUpperCase(),
                        url: requestUrl,
                        attempt: attemptNumber
                    };
                    if (requestVerbose && config.data !== undefined) {
                        requestLog.data = redactBody(config.data, redactKeys);
                    }
                    await requestWriteLog(requestLog);
                }
                const attemptStartedAt = performance.now();
                try {
                    const response = await client.request(config);
                    finalStatus = response.status;
                    if (requestWriteLog) {
                        await requestWriteLog({
                            event: 'response',
                            method: method.toUpperCase(),
                            url: requestUrl,
                            attempt: attemptNumber,
                            status: response.status,
                            durationMs: performance.now() - attemptStartedAt
                        });
                    }
                    return response;
                } catch (error) {
                    finalStatus = error.response?.status ?? 'FAIL';
                    if (requestWriteLog) {
                        await requestWriteLog({
                            event: 'error',
                            method: method.toUpperCase(),
                            url: requestUrl,
                            attempt: attemptNumber,
                            status: error.response?.status,
                            code: error.code,
                            durationMs: performance.now() - attemptStartedAt
                        });
                    }
                    const retryableError = axios.isAxiosError(error)
                        && !axios.isCancel(error)
                        && (error.response
                            ? retryableStatuses.has(error.response.status)
                            : Boolean(error.request));

                    if (attempt >= requestRetries || (!safeMethods.has(method) && !requestRetryUnsafeMethods)
                        || !retryableError || config.signal?.aborted) {
                        if (expectedStatus !== undefined && error.response) {
                            error.message = `Expected HTTP status ${expectedStatus}, received ${error.response.status}`;
                        }
                        throw error;
                    }

                    const delay = requestRetryInterval === undefined
                        ? Math.min(requestRetryDelay * (2 ** attempt), maxDelay)
                        : requestRetryInterval === null
                            ? 0
                            : requestRetryInterval[attempt] ?? 0;
                    await waitForRetry(delay, config.signal);
                    attempt += 1;
                }
            }
        } finally {
            if (requestRecordTimings) {
                const timing = {
                    url: requestUrl,
                    method: method.toUpperCase(),
                    startedAt,
                    finishedAt: new Date().toISOString(),
                    durationMs: performance.now() - timingStartedAt,
                    attempts: attemptCount,
                    status: finalStatus
                };
                const timings = timingInformation[requestUrl] || (timingInformation[requestUrl] = []);
                timings.push(timing);
                if (requestWriteLog) {
                    await requestWriteLog({ event: 'timing', ...timing });
                }
            }
        }
    }

    return {
        request,
        get: (url, config = {}) => request({ ...config, method: 'get', url }),
        post: (url, data, config = {}) => request({ ...config, method: 'post', url, data }),
        put: (url, data, config = {}) => request({ ...config, method: 'put', url, data }),
        patch: (url, data, config = {}) => request({ ...config, method: 'patch', url, data }),
        delete: (url, config = {}) => request({ ...config, method: 'delete', url }),
        timingInformation
    };
}

export { assertResponse } from './assertResponse.js';
export { apiKeyAuth, bearerAuth, createOAuthTokenProvider } from './auth.js';
export { loadApiConfig, validateApiConfig } from './apiConfig.js';
export { createFixtureScope, withFixtureScope } from './testFixtures.js';
export { createTestDataFactory, createUniqueId } from './testData.js';
export { assertResponseTime, pollUntil, PollTimeoutError } from './testHelpers.js';
