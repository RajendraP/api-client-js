import axios from 'axios';

function requireSecret(value, name) {
    if (typeof value !== 'string' || value.trim() === '' || /[\r\n]/.test(value)) {
        throw new TypeError(`${name} must be a non-empty string without line breaks`);
    }
}

export function bearerAuth(token) {
    requireSecret(token, 'token');
    return { headers: { Authorization: `Bearer ${token}` } };
}

export function apiKeyAuth({ name, value, location = 'header' } = {}) {
    requireSecret(name, 'name');
    requireSecret(value, 'value');
    if (location === 'header') {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
            throw new TypeError('header API key name is not a valid HTTP header name');
        }
        return { headers: { [name]: value } };
    }
    if (location === 'query') {
        return { params: { [name]: value } };
    }
    throw new TypeError('API key location must be "header" or "query"');
}

function redactOAuthError(error) {
    if (!axios.isAxiosError(error) || !error.config) {
        return error;
    }
    if (error.config.auth) {
        error.config.auth = { username: '[REDACTED]', password: '[REDACTED]' };
    }
    if (error.config.headers) {
        const headers = axios.AxiosHeaders.from(error.config.headers);
        if (headers.has('Authorization')) {
            headers.set('Authorization', '[REDACTED]');
        }
        error.config.headers = headers;
    }
    return error;
}

export function createOAuthTokenProvider({
    tokenUrl,
    clientId,
    clientSecret,
    scope,
    audience,
    timeout = 10000,
    clockSkewMs = 30000
} = {}) {
    requireSecret(tokenUrl, 'tokenUrl');
    requireSecret(clientId, 'clientId');
    requireSecret(clientSecret, 'clientSecret');
    const parsedTokenUrl = new URL(tokenUrl);
    const localHttpHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    if (parsedTokenUrl.protocol !== 'https:'
        && !(parsedTokenUrl.protocol === 'http:' && localHttpHosts.has(parsedTokenUrl.hostname))) {
        throw new TypeError('tokenUrl must use HTTPS (HTTP is allowed only for localhost)');
    }
    if (parsedTokenUrl.username || parsedTokenUrl.password) {
        throw new TypeError('tokenUrl must not contain credentials');
    }
    if (scope !== undefined && (typeof scope !== 'string' || scope.trim() === '')) {
        throw new TypeError('scope must be a non-empty string');
    }
    if (audience !== undefined && (typeof audience !== 'string' || audience.trim() === '')) {
        throw new TypeError('audience must be a non-empty string');
    }
    if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new RangeError('timeout must be a positive finite number');
    }
    if (!Number.isFinite(clockSkewMs) || clockSkewMs < 0) {
        throw new RangeError('clockSkewMs must be a non-negative finite number');
    }

    let cachedToken;
    let expiresAt = 0;
    let inFlight;

    async function requestToken() {
        const form = new URLSearchParams({ grant_type: 'client_credentials' });
        if (scope !== undefined) {
            form.set('scope', scope);
        }
        if (audience !== undefined) {
            form.set('audience', audience);
        }

        try {
            const response = await axios.post(tokenUrl, form.toString(), {
                auth: { username: clientId, password: clientSecret },
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                timeout
            });
            const token = response.data?.access_token;
            if (typeof token !== 'string' || token.trim() === '') {
                throw new Error('OAuth token response is missing access_token');
            }
            const tokenType = response.data.token_type;
            if (tokenType !== undefined
                && (typeof tokenType !== 'string' || tokenType.toLowerCase() !== 'bearer')) {
                throw new Error('OAuth token response uses an unsupported token_type');
            }

            const expiresIn = Number(response.data.expires_in);
            const lifetimeMs = Number.isFinite(expiresIn) && expiresIn > 0
                ? expiresIn * 1000
                : 0;
            if (lifetimeMs > clockSkewMs) {
                cachedToken = token;
                expiresAt = Date.now() + lifetimeMs;
            } else {
                cachedToken = undefined;
                expiresAt = 0;
            }
            return token;
        } catch (error) {
            throw redactOAuthError(error);
        }
    }

    async function getToken({ forceRefresh = false } = {}) {
        if (typeof forceRefresh !== 'boolean') {
            throw new TypeError('forceRefresh must be a boolean');
        }
        if (!forceRefresh && cachedToken && Date.now() + clockSkewMs < expiresAt) {
            return cachedToken;
        }
        if (!inFlight) {
            inFlight = requestToken();
        }
        try {
            return await inFlight;
        } finally {
            inFlight = undefined;
        }
    }

    return {
        getToken,
        async getAuthConfig(options) {
            return bearerAuth(await getToken(options));
        },
        invalidate() {
            cachedToken = undefined;
            expiresAt = 0;
        }
    };
}
