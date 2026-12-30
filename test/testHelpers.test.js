import { assert } from 'chai';
import {
    assertResponse,
    assertResponseTime,
    PollTimeoutError,
    pollUntil
} from '../utils/apiClient.js';

describe('additional API test helpers', function () {
    it('matches nested partial response bodies and reports expected/actual values', function () {
        const response = {
            status: 200,
            data: {
                id: 7,
                user: { name: 'Mina', role: 'admin' },
                items: [{ id: 1 }, { id: 2 }]
            }
        };
        assertResponse(response, {
            bodyContains: { user: { name: 'Mina' } }
        });

        try {
            assertResponse(response, { bodyContains: { user: { name: 'Other' } } });
            assert.fail('Expected a partial body assertion to fail');
        } catch (error) {
            assert.strictEqual(error.actual, 'Mina');
            assert.strictEqual(error.expected, 'Other');
            assert.include(error.message, '$.user.name');
        }
    });

    it('asserts that a request completes within a response-time threshold', async function () {
        const result = await assertResponseTime(
            async () => ({ status: 200 }),
            { maxDurationMs: 1000 }
        );
        assert.strictEqual(result.response.status, 200);
        assert.isAtLeast(result.durationMs, 0);

        try {
            await assertResponseTime(
                () => new Promise((resolve) => setTimeout(resolve, 20)),
                { maxDurationMs: 1 }
            );
            assert.fail('Expected the response-time assertion to fail');
        } catch (error) {
            assert.strictEqual(error.name, 'AssertionError');
            assert.isAbove(error.actual, error.expected);
            assert.include(error.message, 'Expected: <= 1 ms');
        }
    });

    it('polls until a condition succeeds and retries only selected errors', async function () {
        let attempts = 0;
        const result = await pollUntil(async () => {
            attempts += 1;
            if (attempts === 1) {
                const error = new Error('not ready');
                error.status = 404;
                throw error;
            }
            return { ready: attempts >= 3 };
        }, {
            intervalMs: 5,
            timeoutMs: 500,
            until: (value) => value.ready,
            retryOnError: (error) => error.status === 404
        });

        assert.isTrue(result.ready);
        assert.strictEqual(attempts, 3);
    });

    it('fails with a timeout error when polling never succeeds', async function () {
        try {
            await pollUntil(async () => false, {
                intervalMs: 5,
                timeoutMs: 20
            });
            assert.fail('Expected polling to time out');
        } catch (error) {
            assert.instanceOf(error, PollTimeoutError);
            assert.strictEqual(error.timeoutMs, 20);
            assert.isAbove(error.attempts, 1);
        }
    });

    it('does not report success when an operation finishes after the timeout', async function () {
        try {
            await pollUntil(
                () => new Promise((resolve) => setTimeout(() => resolve(true), 20)),
                { intervalMs: 5, timeoutMs: 1 }
            );
            assert.fail('Expected the slow operation to exceed the polling timeout');
        } catch (error) {
            assert.instanceOf(error, PollTimeoutError);
            assert.strictEqual(error.attempts, 1);
        }
    });

    it('aborts in-flight operations when the polling timeout expires', async function () {
        let operationAborted = false;
        try {
            await pollUntil((signal) => new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => {
                    operationAborted = true;
                    reject(new Error('operation aborted'));
                }, { once: true });
            }), {
                intervalMs: 5,
                timeoutMs: 10
            });
            assert.fail('Expected polling to time out');
        } catch (error) {
            assert.instanceOf(error, PollTimeoutError);
        }
        assert.isTrue(operationAborted);
    });
});
