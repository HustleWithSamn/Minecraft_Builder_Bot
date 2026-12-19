'use strict';

const Ajv = require('ajv');

const ajv = new Ajv({
  allErrors: true,
  coerceTypes: true,
  useDefaults: true,
  removeAdditional: false,
  strict: false,
});

const validatorCache = new WeakMap();

/**
 * Compile and cache an AJV validator for a JSON schema.
 */
function compileSchema(schema) {
  if (!schema || typeof schema !== 'object') {
    throw new Error('Schema must be a valid JSON Schema object.');
  }
  if (validatorCache.has(schema)) {
    return validatorCache.get(schema);
  }
  const validate = ajv.compile(schema);
  validatorCache.set(schema, validate);
  return validate;
}

/**
 * Validate tool arguments against a JSON Schema.
 * Returns { valid: true, value } or { valid: false, errors, message }.
 */
function validateWithSchema(schema, args) {
  if (schema.type === 'object' && Object.keys(schema.properties || {}).length === 0 &&
      args && Object.keys(args).length === 1 && args[''] === '{}') args = {};
  const input = decodeStructuredArguments(args && typeof args === 'object' && !Array.isArray(args) ? args : {}, schema);
  const validate = compileSchema(schema);
  const valid = validate(input);
  if (valid) {
    return { valid: true, value: input };
  }

  const errors = [...new Set((validate.errors || []).map((err) => {
    const field = err.instancePath ? err.instancePath.replace(/^\//, '').replace(/\//g, '.') : '(root)';
    if (err.keyword === 'additionalProperties') return `${field}.${err.params.additionalProperty}: unknown argument`;
    if (err.keyword === 'required') return `${field}.${err.params.missingProperty}: required`;
    if (err.keyword === 'enum') return `${field}: choose one of ${err.params.allowedValues.join(', ')}`;
    if (err.keyword === 'anyOf') return 'arguments must match one allowed form';
    return `${field}: ${err.message}`;
  }))].slice(0, 10);
  const allowedKeys = Object.keys(schema.properties || {});
  const forms = (schema.anyOf || []).map(choice => choice.required?.join(', ')).filter(Boolean);
  const guidance = [
    allowedKeys.length && allowedKeys.length <= 22 ? `Allowed keys: ${allowedKeys.join(', ')}.` : '',
    forms.length ? `Supply one of: ${forms.map(form => `{${form}}`).join(' or ')}.` : '',
  ].filter(Boolean).join(' ');

  return {
    valid: false,
    errors,
    message: `Parameter validation failed: ${errors.join('; ')}.${guidance ? ` ${guidance}` : ''}`,
  };
}

// Some providers encode nested arrays/objects as JSON strings. Decode only a
// field whose declared type agrees; all names, bounds and enums still validate.
function decodeStructuredArguments(value, schema) {
  if (typeof value === 'string' && ['array', 'object'].includes(schema?.type)) {
    try {
      const parsed = JSON.parse(value);
      if ((schema.type === 'array' && Array.isArray(parsed)) ||
          (schema.type === 'object' && parsed && typeof parsed === 'object' && !Array.isArray(parsed))) value = parsed;
    } catch (_err) { /* Leave malformed input for schema validation. */ }
  }
  if (schema?.type === 'array' && Array.isArray(value)) {
    return value.map(item => decodeStructuredArguments(item, schema.items));
  }
  if (schema?.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeStructuredArguments(item, schema.properties?.[key])]));
  }
  return value;
}

/**
 * Safely parse JSON arguments returned by an LLM tool call.
 */
function parseToolArguments(rawArgs) {
  if (rawArgs === undefined || rawArgs === null || rawArgs === '') {
    return { ok: true, value: {} };
  }
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return { ok: true, value: rawArgs };
  }
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return { ok: true, value: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Tool arguments JSON must decode to an object.' };
      }
      return { ok: true, value: parsed };
    } catch (err) {
      return { ok: false, error: `Malformed JSON tool arguments: ${err.message}` };
    }
  }
  return { ok: false, error: 'Tool arguments must be a JSON string or plain object.' };
}

/**
 * Normalize a Minecraft item or block name (e.g. "Oak Log" -> "oak_log").
 */
function normalizeMinecraftName(name) {
  if (typeof name !== 'string') return '';
  return name
    .trim()
    .toLowerCase()
    .replace(/^minecraft:/, '')
    .replace(/[\s-]+/g, '_');
}

module.exports = {
  ajv,
  compileSchema,
  validateWithSchema,
  parseToolArguments,
  normalizeMinecraftName,
};
