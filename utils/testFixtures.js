export function createFixtureScope() {
    const cleanups = [];
    let closed = false;

    function addCleanup(cleanup) {
        if (closed) {
            throw new Error('Cannot register cleanup after the fixture scope is closed');
        }
        if (typeof cleanup !== 'function') {
            throw new TypeError('cleanup must be a function');
        }
        cleanups.push(cleanup);
    }

    return {
        addCleanup,
        track(resource, cleanup) {
            if (typeof cleanup !== 'function') {
                throw new TypeError('cleanup must be a function');
            }
            addCleanup(() => cleanup(resource));
            return resource;
        },
        async cleanup() {
            if (closed) {
                return;
            }
            closed = true;
            const errors = [];
            for (const cleanup of cleanups.reverse()) {
                try {
                    await cleanup();
                } catch (error) {
                    errors.push(error);
                }
            }
            if (errors.length > 0) {
                throw new AggregateError(errors, 'One or more fixture cleanups failed');
            }
        }
    };
}

export async function withFixtureScope(run) {
    if (typeof run !== 'function') {
        throw new TypeError('run must be a function');
    }

    const scope = createFixtureScope();
    let result;
    let runError;
    let runFailed = false;
    try {
        result = await run(scope);
    } catch (error) {
        runError = error;
        runFailed = true;
    }

    let cleanupError;
    let cleanupFailed = false;
    try {
        await scope.cleanup();
    } catch (error) {
        cleanupError = error;
        cleanupFailed = true;
    }

    if (runFailed && cleanupFailed) {
        throw new AggregateError([runError, cleanupError], 'Fixture run and cleanup both failed');
    }
    if (runFailed) {
        throw runError;
    }
    if (cleanupFailed) {
        throw cleanupError;
    }
    return result;
}
