import { randomUUID } from 'node:crypto';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createUniqueId(prefix = 'test') {
    if (typeof prefix !== 'string' || prefix.trim() === '') {
        throw new TypeError('prefix must be a non-empty string');
    }
    return `${prefix}-${randomUUID()}`;
}

export function createTestDataFactory(createData, { idField = 'id', prefix = 'test' } = {}) {
    if (typeof createData !== 'function') {
        throw new TypeError('createData must be a function');
    }
    if (typeof idField !== 'string' || idField.trim() === '') {
        throw new TypeError('idField must be a non-empty string');
    }
    if (typeof prefix !== 'string' || prefix.trim() === '') {
        throw new TypeError('prefix must be a non-empty string');
    }

    return (overrides = {}) => {
        if (!isObject(overrides)) {
            throw new TypeError('overrides must be an object');
        }
        const id = Object.hasOwn(overrides, idField) ? overrides[idField] : createUniqueId(prefix);
        const data = createData(id);
        if (!isObject(data)) {
            throw new TypeError('createData must return an object');
        }
        return { ...data, [idField]: id, ...overrides };
    };
}
