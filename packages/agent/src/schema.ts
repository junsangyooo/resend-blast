/**
 * The JSON Schema subset our tool inputs use, and a validator for it. Every tool input is checked here
 * before it reaches the Worker client (MCP, CLI and the in-app chat all pass through `validateInput`).
 */
import { isEmail } from '@email-blast/core/recipients';

export type JsonSchema =
  | { type: 'string'; description?: string; enum?: readonly string[]; minLength?: number; maxLength?: number; format?: 'email' | 'date' }
  | { type: 'integer'; description?: string; minimum?: number; maximum?: number; default?: number }
  | { type: 'boolean'; description?: string; default?: boolean }
  | { type: 'array'; description?: string; items: JsonSchema; minItems?: number; maxItems?: number }
  | ObjectSchema;

export interface ObjectSchema {
  type: 'object';
  description?: string;
  properties: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties: false;
}

const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/;

function check(schema: JsonSchema, value: unknown, path: string, errors: string[]): void {
  const at = path || 'input';
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return void errors.push(`${at}: expected a string`);
      if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(', ')}`);
      if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: at most ${schema.maxLength} characters`);
      if (schema.format === 'email' && !isEmail(value)) errors.push(`${at}: not an email address`);
      if (schema.format === 'date' && (!DATE.test(value) || Number.isNaN(Date.parse(value)))) errors.push(`${at}: not an ISO date`);
      return;
    }
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return void errors.push(`${at}: expected an integer`);
      if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: at least ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: at most ${schema.maximum}`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${at}: expected true or false`);
      return;
    case 'array':
      if (!Array.isArray(value)) return void errors.push(`${at}: expected a list`);
      if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: at most ${schema.maxItems} items`);
      value.forEach((v, i) => check(schema.items, v, `${at}[${i}]`, errors));
      return;
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return void errors.push(`${at}: expected an object`);
      const obj = value as Record<string, unknown>;
      for (const key of schema.required ?? []) if (obj[key] === undefined) errors.push(`${path ? `${path}.` : ''}${key}: required`);
      for (const [key, v] of Object.entries(obj)) {
        const prop = schema.properties[key];
        if (!prop) errors.push(`${path ? `${path}.` : ''}${key}: unknown field`);
        else if (v !== undefined) check(prop, v, path ? `${path}.${key}` : key, errors);
      }
      return;
    }
  }
}

/** Errors in `value` against `schema` (empty when valid). Messages name the field and the rule. */
export function validateInput(schema: ObjectSchema, value: unknown): string[] {
  const errors: string[] = [];
  check(schema, value ?? {}, '', errors);
  return errors;
}
