/**
 * The template language target profiles use for layouts and manifests.
 *
 * - A string that is exactly `"{{a.b}}"` is replaced by the value at `a.b`, of any JSON type.
 * - `"{{a.b?}}"` does the same, but an undefined value removes the key (or array item).
 * - `{{a.b}}` inside a longer string is interpolated as text.
 *
 * An undefined value without `?` is an error, so a profile cannot silently write a hole: a
 * `TemplateValueError` (exit 2 `invalid_input`) naming the template, the field and its `?` form.
 */

import { InputError } from "./errors.ts";

const WHOLE = /^\{\{\s*([\w.-]+)(\?)?\s*\}\}$/;
const INLINE = /\{\{\s*([\w.-]+)\s*\}\}/g;
const OMIT = Symbol("omit");

/** A template value that is undefined and not marked optional: the template, the field and its fix. */
export class TemplateValueError extends InputError {
  readonly template: string;
  readonly field: string;
  /** The `?` form that makes the value optional, when it is a whole value (inline ones cannot be). */
  readonly optional: string | undefined;
  constructor(template: string, field: string, whole: boolean) {
    super(
      `the ${template} template's value "${field}" is undefined: ` +
        (whole
          ? `write "{{${field}?}}" to make it optional, or give the field a value`
          : `a value inside a longer string cannot be optional ("{{${field}?}}" applies only to a whole value), so give the field a value`),
    );
    this.name = "TemplateValueError";
    this.template = template;
    this.field = field;
    this.optional = whole ? `{{${field}?}}` : undefined;
  }
}

export function lookup(context: unknown, path: string): unknown {
  let value: unknown = context;
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Render known values once, keeping unresolved fields separate from literal text. */
export function renderPartial(
  template: string,
  context: unknown,
  unresolved: (path: string) => string,
  literal: (text: string) => string = (text) => text,
): string {
  return template
    .split(INLINE)
    .map((part, i) => {
      if (i % 2 === 0) return literal(part);
      const value = lookup(context, part);
      if (value === undefined) return unresolved(part);
      return literal(typeof value === "string" ? value : JSON.stringify(value));
    })
    .join("");
}

/** Renders `template` as text; `name` (for example `layout.media`) names it in an error. */
export function renderString(template: string, context: unknown, name = "profile"): string {
  return renderPartial(template, context, (path) => {
    throw new TemplateValueError(name, path, false);
  });
}

function renderValue(template: unknown, context: unknown, name: string): unknown {
  if (typeof template === "string") {
    const whole = WHOLE.exec(template);
    if (whole?.[1]) {
      const value = lookup(context, whole[1]);
      if (value === undefined) {
        if (whole[2]) return OMIT;
        throw new TemplateValueError(name, whole[1], true);
      }
      return structuredClone(value);
    }
    return renderString(template, context, name);
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderValue(item, context, name)).filter((item) => item !== OMIT);
  }
  if (template !== null && typeof template === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(template)) {
      const value = renderValue(item, context, name);
      if (value !== OMIT) out[key] = value;
    }
    return out;
  }
  return template;
}

/** Renders a JSON template; `name` (for example `manifest`) names it in an error. */
export function render(template: unknown, context: unknown, name = "profile"): unknown {
  const value = renderValue(template, context, name);
  return value === OMIT ? undefined : value;
}

/**
 * Sets `value` at a dotted path, creating objects on the way. A key of digits followed by another
 * key indexes a list: `renditions.0` creates `renditions` as a list and sets its first entry.
 */
export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let node = target;
  for (const [i, key] of keys.slice(0, -1).entries()) {
    const next = node[key];
    const list = /^\d+$/.test(keys[i + 1] as string);
    if (next === null || typeof next !== "object" || Array.isArray(next) !== list)
      node[key] = list ? [] : {};
    node = node[key] as Record<string, unknown>;
  }
  node[keys[keys.length - 1] as string] = value;
}
