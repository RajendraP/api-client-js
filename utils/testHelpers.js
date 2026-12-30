import { performance } from 'node:perf_hooks';
import { AssertionError } from 'node:assert';

const maxTimerDelay = 2147483647;

export class PollTimeoutError extends Error {
    constructor(timeoutMs, attempts) {
        super(`Polling condition was not met within ${timeoutMs} ms (${attempts} attempts)`);
        this.name = 'PollTimeoutError';
        this.timeoutMs = timeoutMs;
        this.attempts = attempts;
    }
}

export async function assertResponseTime(operation, { maxDurationMs } = {}) {
    if (typeof operation !== 'function') {
        throw new TypeError('operation must be a function');
    }
    if (!Number.isFinite(maxDurationMs) || maxDurationMs < 0) {
        throw new RangeError('maxDurationMs must be a non-negative finite number');
    }

    const startedAt = performance.now();
    const response = await operation();
    const durationMs = performance.now() - startedAt;
    if (durationMs > maxDurationMs) {
        throw new AssertionError({
            message: `Response time exceeded threshold\nExpected: <= ${maxDurationMs} ms\nActual: ${durationMs.toFixed(2)} ms`,
            actual: durationMs,
            expected: maxDurationMs,
            operator: '<='
        });
    }
    return { response, durationMs };
}

function abortError() {
    const error = new Error('Polling was aborted');
    error.name = 'AbortError';
    return error;
}

function wait(delayMs, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError());
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        function onAbort() {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            reject(abortError());
        }
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function pollUntil(operation, {
    until = Boolean,
    intervalMs = 100,
    timeoutMs = 5000,
    retryOnError = () => false,
    signal
} = {}) {
    if (typeof operation !== 'function') {
        throw new TypeError('operation must be a function');
    }
    if (typeof until !== 'function') {
        throw new TypeError('until must be a function');
    }
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new RangeError('intervalMs must be a positive finite number');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > maxTimerDelay) {
        throw new RangeError(`timeoutMs must be a positive finite number no greater than ${maxTimerDelay}`);
    }
    if (typeof retryOnError !== 'function') {
        throw new TypeError('retryOnError must be a function');
    }
    if (signal !== undefined
        && (typeof signal.aborted !== 'boolean'
            || typeof signal.addEventListener !== 'function'
            || typeof signal.removeEventListener !== 'function')) {
        throw new TypeError('signal must be an AbortSignal');
    }

    if (signal?.aborted) {
        throw abortError();
    }

    const deadline = performance.now() + timeoutMs;
    const controller = new AbortController();
    let attempts = 0;
    let rejectAbort;
    let rejectTimeout;
    const timeoutPromise = new Promise((_, reject) => {
        rejectTimeout = reject;
    });
    const abortPromise = signal
        ? new Promise((_, reject) => {
            rejectAbort = reject;
        })
        : new Promise(() => {});
    const onExternalAbort = () => {
        controller.abort();
        rejectAbort(abortError());
    };
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    const timeoutId = setTimeout(() => {
        rejectTimeout(new PollTimeoutError(timeoutMs, attempts));
        controller.abort();
    }, timeoutMs);

    try {
        while (true) {
            attempts += 1;
            let value;
            let hasValue = false;
            try {
                value = await Promise.race([
                    Promise.resolve().then(() => operation(controller.signal)),
                    timeoutPromise,
                    abortPromise
                ]);
                hasValue = true;
            } catch (error) {
                if (error instanceof PollTimeoutError || error.name === 'AbortError') {
                    throw error;
                }
                if (!await Promise.race([
                    Promise.resolve().then(() => retryOnError(error)),
                    timeoutPromise,
                    abortPromise
                ])) {
                    throw error;
                }
            }
            if (signal?.aborted) {
                throw abortError();
            }
            const conditionMet = hasValue && await Promise.race([
                Promise.resolve().then(() => until(value)),
                timeoutPromise,
                abortPromise
            ]);
            if (conditionMet && performance.now() <= deadline) {
                return value;
            }

            const remainingMs = deadline - performance.now();
            if (remainingMs <= 0) {
                throw new PollTimeoutError(timeoutMs, attempts);
            }
            await Promise.race([
                wait(Math.min(intervalMs, remainingMs), controller.signal),
                timeoutPromise,
                abortPromise
            ]);
        }
    } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
        controller.abort();
    }
}
