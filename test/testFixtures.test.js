import { assert } from 'chai';
import {
    createFixtureScope,
    createTestDataFactory,
    createUniqueId,
    withFixtureScope
} from '../utils/apiClient.js';

describe('test fixtures and data factories', function () {
    it('cleans tracked resources in reverse order and only once', async function () {
        const cleaned = [];
        const scope = createFixtureScope();
        const resource = { id: 'resource-1' };

        assert.strictEqual(scope.track(resource, async (tracked) => {
            cleaned.push(tracked.id);
        }), resource);
        scope.addCleanup(() => cleaned.push('last-registered'));

        await scope.cleanup();
        await scope.cleanup();
        assert.deepEqual(cleaned, ['last-registered', 'resource-1']);
    });

    it('continues cleanup after failures and reports every cleanup error', async function () {
        const cleaned = [];
        const firstError = new Error('first cleanup failed');
        const secondError = new Error('second cleanup failed');
        const scope = createFixtureScope();
        scope.addCleanup(() => {
            cleaned.push('first');
            throw firstError;
        });
        scope.addCleanup(() => {
            cleaned.push('second');
            throw secondError;
        });

        try {
            await scope.cleanup();
            assert.fail('Expected fixture cleanup to fail');
        } catch (error) {
            assert.instanceOf(error, AggregateError);
            assert.deepEqual(error.errors, [secondError, firstError]);
        }
        assert.deepEqual(cleaned, ['second', 'first']);
    });

    it('runs cleanup when fixture setup or test code fails', async function () {
        const failure = new Error('test failed');
        let cleaned = false;

        try {
            await withFixtureScope(async (scope) => {
                scope.addCleanup(() => { cleaned = true; });
                throw failure;
            });
            assert.fail('Expected fixture run to fail');
        } catch (error) {
            assert.strictEqual(error, failure);
        }
        assert.isTrue(cleaned);
    });

    it('preserves both run and cleanup failures', async function () {
        const runError = new Error('test failed');
        const cleanupError = new Error('cleanup failed');

        try {
            await withFixtureScope(async (scope) => {
                scope.addCleanup(() => { throw cleanupError; });
                throw runError;
            });
            assert.fail('Expected fixture run and cleanup to fail');
        } catch (error) {
            assert.instanceOf(error, AggregateError);
            assert.strictEqual(error.errors[0], runError);
            assert.instanceOf(error.errors[1], AggregateError);
            assert.strictEqual(error.errors[1].errors[0], cleanupError);
        }
    });

    it('creates unique IDs and factory data with overridable fields', function () {
        const firstId = createUniqueId('user');
        const secondId = createUniqueId('user');
        assert.notStrictEqual(firstId, secondId);

        const userFactory = createTestDataFactory(
            (id) => ({ email: `${id}@example.test`, role: 'reader' }),
            { prefix: 'user' }
        );
        const first = userFactory();
        const second = userFactory({ role: 'admin' });

        assert.notStrictEqual(first.id, second.id);
        assert.strictEqual(first.email, `${first.id}@example.test`);
        assert.strictEqual(second.email, `${second.id}@example.test`);
        assert.strictEqual(second.role, 'admin');
    });
});
