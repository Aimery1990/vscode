/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-141: checks an AI Agent's JSON answer against the card's JSON Schema. A small checker of the common keywords
 * (type, enum, const, properties, required, additionalProperties, items, prefixItems, min/max Items, min/max Length,
 * pattern, minimum / maximum (also exclusive), multipleOf, anyOf / oneOf / allOf / not, local $ref to #/$defs or
 * #/definitions). Other keywords are ignored. Problems are plain sentences with the JSON path, e.g.
 * "answer.items[2].status must be one of "open", "done" (got "closed")".
 */

type Schema = Record<string, unknown>;

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** The schema text of the card as an object, or an error. Empty text: any JSON value. */
export function parseJsonSchemaText(text: string | undefined): { schema?: Schema; error?: string } {
	const t = (text ?? '').trim();
	if (!t) {
		return { schema: {} };
	}
	try {
		const v = JSON.parse(t);
		if (typeof v === 'boolean') {
			return { schema: v ? {} : { not: {} } };
		}
		return isRecord(v) ? { schema: v } : { error: 'The JSON Schema must be a JSON object, e.g. {"type": "object", "properties": {...}}.' };
	} catch (e) {
		return { error: `The JSON Schema is not valid JSON (${e instanceof Error ? e.message : String(e)}).` };
	}
}

function typeOf(v: unknown): string {
	if (v === null) {
		return 'null';
	}
	if (Array.isArray(v)) {
		return 'array';
	}
	if (typeof v === 'number') {
		return Number.isInteger(v) ? 'integer' : 'number';
	}
	return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
	const actual = typeOf(v);
	return t === actual || (t === 'number' && actual === 'integer');
}

function show(v: unknown): string {
	const s = JSON.stringify(v);
	return s === undefined ? String(v) : (s.length > 60 ? `${s.slice(0, 60)}...` : s);
}

function resolveRef(root: Schema, ref: string): Schema | undefined {
	const m = ref.match(/^#\/(\$defs|definitions)\/(.+)$/);
	if (!m) {
		return undefined;
	}
	const defs = root[m[1]];
	const target = isRecord(defs) ? defs[decodeURIComponent(m[2]).replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
	return isRecord(target) ? target : undefined;
}

const MAX_PROBLEMS = 10;

function check(v: unknown, schema: unknown, path: string, root: Schema, out: string[], depth: number): void {
	if (out.length >= MAX_PROBLEMS || depth > 40) {
		return;
	}
	if (schema === false) {
		out.push(`${path} is not allowed`);
		return;
	}
	if (!isRecord(schema)) {
		return;
	}
	if (typeof schema.$ref === 'string') {
		const target = resolveRef(root, schema.$ref);
		if (target) {
			check(v, target, path, root, out, depth + 1);
		}
	}
	const types = Array.isArray(schema.type) ? schema.type.map(String) : (typeof schema.type === 'string' ? [schema.type] : []);
	if (types.length > 0 && !types.some(t => typeMatches(v, t))) {
		out.push(`${path} must be ${types.join(' or ')} (got ${typeOf(v)})`);
		return;
	}
	if (Array.isArray(schema.enum) && !schema.enum.some(e => JSON.stringify(e) === JSON.stringify(v))) {
		out.push(`${path} must be one of ${schema.enum.map(show).join(', ')} (got ${show(v)})`);
	}
	if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(v)) {
		out.push(`${path} must be ${show(schema.const)} (got ${show(v)})`);
	}
	if (typeof v === 'string') {
		if (typeof schema.minLength === 'number' && v.length < schema.minLength) {
			out.push(`${path} must have at least ${schema.minLength} characters`);
		}
		if (typeof schema.maxLength === 'number' && v.length > schema.maxLength) {
			out.push(`${path} must have at most ${schema.maxLength} characters`);
		}
		if (typeof schema.pattern === 'string') {
			try {
				if (!new RegExp(schema.pattern, 'u').test(v)) {
					out.push(`${path} must match the pattern ${schema.pattern} (got ${show(v)})`);
				}
			} catch {
				// a pattern the checker cannot read is ignored
			}
		}
	}
	if (typeof v === 'number') {
		if (typeof schema.minimum === 'number' && v < schema.minimum) {
			out.push(`${path} must be at least ${schema.minimum} (got ${v})`);
		}
		if (typeof schema.maximum === 'number' && v > schema.maximum) {
			out.push(`${path} must be at most ${schema.maximum} (got ${v})`);
		}
		if (typeof schema.exclusiveMinimum === 'number' && v <= schema.exclusiveMinimum) {
			out.push(`${path} must be more than ${schema.exclusiveMinimum} (got ${v})`);
		}
		if (typeof schema.exclusiveMaximum === 'number' && v >= schema.exclusiveMaximum) {
			out.push(`${path} must be less than ${schema.exclusiveMaximum} (got ${v})`);
		}
		if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0 && Math.abs(v / schema.multipleOf - Math.round(v / schema.multipleOf)) > 1e-9) {
			out.push(`${path} must be a multiple of ${schema.multipleOf} (got ${v})`);
		}
	}
	if (Array.isArray(v)) {
		if (typeof schema.minItems === 'number' && v.length < schema.minItems) {
			out.push(`${path} must have at least ${schema.minItems} item${schema.minItems === 1 ? '' : 's'} (got ${v.length})`);
		}
		if (typeof schema.maxItems === 'number' && v.length > schema.maxItems) {
			out.push(`${path} must have at most ${schema.maxItems} item${schema.maxItems === 1 ? '' : 's'} (got ${v.length})`);
		}
		const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : [];
		v.forEach((item, i) => {
			const s = i < prefix.length ? prefix[i] : schema.items;
			if (s !== undefined) {
				check(item, s, `${path}[${i}]`, root, out, depth + 1);
			}
		});
	}
	if (isRecord(v)) {
		const props = isRecord(schema.properties) ? schema.properties : {};
		for (const key of Array.isArray(schema.required) ? schema.required.map(String) : []) {
			if (!Object.prototype.hasOwnProperty.call(v, key)) {
				out.push(`${path} must have "${key}"`);
			}
		}
		for (const [key, value] of Object.entries(v)) {
			if (Object.prototype.hasOwnProperty.call(props, key)) {
				check(value, props[key], `${path}.${key}`, root, out, depth + 1);
			} else if (schema.additionalProperties === false) {
				out.push(`${path} must not have "${key}" (not in the schema)`);
			} else if (isRecord(schema.additionalProperties)) {
				check(value, schema.additionalProperties, `${path}.${key}`, root, out, depth + 1);
			}
		}
	}
	if (Array.isArray(schema.allOf)) {
		for (const s of schema.allOf) {
			check(v, s, path, root, out, depth + 1);
		}
	}
	const passes = (s: unknown) => {
		const sub: string[] = [];
		check(v, s, path, root, sub, depth + 1);
		return sub.length === 0;
	};
	if (Array.isArray(schema.anyOf) && !schema.anyOf.some(passes)) {
		out.push(`${path} matches none of the allowed shapes (anyOf)`);
	}
	if (Array.isArray(schema.oneOf) && schema.oneOf.filter(passes).length !== 1) {
		out.push(`${path} must match exactly one of the allowed shapes (oneOf)`);
	}
	if (schema.not !== undefined && passes(schema.not)) {
		out.push(`${path} has a shape the schema does not allow (not)`);
	}
}

/** The problems of `value` against `schema` (empty: it matches). At most 10 problems are listed. */
export function checkJsonSchema(value: unknown, schema: Schema, path = 'answer'): string[] {
	const out: string[] = [];
	check(value, schema, path, schema, out, 0);
	return out.slice(0, MAX_PROBLEMS);
}
