function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readNumber(env, key, label, { integer = false } = {}) {
    if (!Object.hasOwn(env, key)) {
        return undefined;
    }
    const rawValue = env[key];
    if ((typeof rawValue !== 'string' && typeof rawValue !== 'number')
        || String(rawValue).trim() === '') {
        throw new TypeError(`${key} must be a valid ${label}`);
    }
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value))) {
        throw new RangeError(`${key} must be a non-negative ${integer ? 'integer' : 'number'}`);
    }
    return value;
}

export function validateApiConfig(config, { required = ['baseURL'] } = {}) {
    if (!isObject(config)) {
        throw new TypeError('API config must be an object');
    }
    if (!Array.isArray(required) || required.some((key) => typeof key !== 'string' || key === '')) {
        throw new TypeError('required must be an array of config key names');
    }
    for (const key of required) {
        if (config[key] === undefined || config[key] === null || config[key] === '') {
            throw new Error(`Missing required API configuration: ${key}`);
        }
    }

    if (config.baseURL !== undefined) {
        if (typeof config.baseURL !== 'string' || config.baseURL.trim() === '') {
            throw new TypeError('baseURL must be a non-empty URL');
        }
        let parsed;
        try {
            parsed = new URL(config.baseURL);
        } catch {
            throw new TypeError('baseURL must be a valid absolute URL');
        }
        if (!['http:', 'https:'].includes(parsed.protocol)) {
            throw new TypeError('baseURL must use HTTP or HTTPS');
        }
        if (parsed.username || parsed.password) {
            throw new TypeError('baseURL must not contain credentials');
        }
    }
    if (config.timeout !== undefined
        && (!Number.isFinite(config.timeout) || config.timeout < 0)) {
        throw new RangeError('timeout must be a non-negative finite number');
    }
    if (config.retries !== undefined
        && (!Number.isSafeInteger(config.retries) || config.retries < 0)) {
        throw new RangeError('retries must be a non-negative safe integer');
    }
    return { ...config };
}

export function loadApiConfig({
    env = process.env,
    baseUrlKey = 'API_BASE_URL',
    timeoutKey = 'API_TIMEOUT_MS',
    retriesKey = 'API_RETRIES',
    requiredEnv = [baseUrlKey],
    defaults = {}
} = {}) {
    if (!isObject(env)) {
        throw new TypeError('env must be an object');
    }
    if (!Array.isArray(requiredEnv) || requiredEnv.some((key) => typeof key !== 'string' || key === '')) {
        throw new TypeError('requiredEnv must be an array of environment variable names');
    }
    if (!isObject(defaults)) {
        throw new TypeError('defaults must be an object');
    }

    for (const key of requiredEnv) {
        if (typeof env[key] !== 'string' || env[key].trim() === '') {
            throw new Error(`Missing required environment variable: ${key}`);
        }
    }
    if (typeof env[baseUrlKey] !== 'string' || env[baseUrlKey].trim() === '') {
        throw new Error(`Missing required environment variable: ${baseUrlKey}`);
    }

    const config = { ...defaults, baseURL: env[baseUrlKey] };
    const timeout = readNumber(env, timeoutKey, 'timeout');
    const retries = readNumber(env, retriesKey, 'retry count', { integer: true });
    if (timeout !== undefined) {
        config.timeout = timeout;
    }
    if (retries !== undefined) {
        config.retries = retries;
    }
    return validateApiConfig(config);
}
