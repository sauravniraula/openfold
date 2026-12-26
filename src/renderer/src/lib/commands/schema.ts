/** The part of JSON Schema the commands use. The same object is sent to the client and checks its input. */
export interface Schema {
  type: string | string[]
  description?: string
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: false
  items?: Schema
  enum?: readonly string[]
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  minLength?: number
  pattern?: string
}

/** What a command may do, for callers that may not do everything. */
export interface Traits {
  /** Changes nothing at all. */
  readOnly?: boolean
  /** Changes nothing that is stored, only what the person sees, such as which document is open. True for all that is `readOnly`. */
  look?: boolean
  /** Works with a document, but does not change it, such as saving it. */
  keeps?: boolean
  /** What is different in the browser. False leaves the command out there. */
  web?: false | { description?: string; inputSchema?: Schema }
}
export interface Command extends Traits {
  name: string
  description: string
  inputSchema: Schema
  run(args: never): Promise<unknown>
}
export const READS: Traits = { readOnly: true, look: true }

export const object = (properties: Record<string, Schema>, required: string[] = [], description?: string): Schema =>
  ({ type: 'object', ...(description ? { description } : {}), properties, ...(required.length ? { required } : {}), additionalProperties: false })
export const text = (description: string, more: Partial<Schema> = {}): Schema => ({ type: 'string', description, ...more })
export const choice = (description: string, options: readonly string[]): Schema => ({ type: 'string', description, enum: options })
export const flag = (description: string): Schema => ({ type: 'boolean', description })
export const list = (description: string, items: Schema, minItems = 1, maxItems = 1000): Schema => ({ type: 'array', description, items, minItems, maxItems })
/** Far beyond any real drawing, but small enough that sums and products stay finite. */
const LIMIT = 1e9
export const number = (description: string, minimum = -LIMIT, maximum = LIMIT): Schema => ({ type: 'number', description, minimum, maximum })
/** A number, or the name of a size of the board to follow. */
export const size = (description: string, minimum?: number, maximum?: number): Schema => ({ ...number(`${description} Or "$Name", a size.`, minimum, maximum), type: ['number', 'string'], pattern: '^\\$.{1,200}$' })
export const integer = (description: string, minimum: number, maximum: number): Schema => ({ type: 'integer', description, minimum, maximum })
export const absolutePath = (description: string): Schema => text(`${description} An absolute path, as get_status and list_folder give them.`, { pattern: '^(/|[A-Za-z]:[\\\\/]|\\\\\\\\)' })

const typeName = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
const matches = (v: unknown, type: string) =>
  type === 'number' ? Number.isFinite(v) : type === 'integer' ? Number.isSafeInteger(v) : typeName(v) === type
const article = (type: string) => (type === 'null' ? type : `${/^[aio]/.test(type) ? 'an' : 'a'} ${type}`)
const shown = (v: unknown) => {
  if (typeof v === 'object' && v) return article(typeName(v))
  const s = typeof v === 'number' ? String(v) : (JSON.stringify(v) ?? String(v))
  return s.length > 60 ? `${s.slice(0, 57)}...` : s
}

function visit(v: unknown, s: Schema, at: string, out: string[]) {
  const name = at || 'The input', types = Array.isArray(s.type) ? s.type : [s.type]
  if (!types.some((t) => matches(v, t))) {
    out.push(`${name} must be ${types.map(article).join(' or ')}, not ${shown(v)}`)
  } else if (typeof v === 'string') {
    if (s.enum && !s.enum.includes(v)) out.push(`${name} must be one of ${s.enum.join(', ')}, not ${shown(v)}`)
    else if (s.minLength && v.trim().length < s.minLength) out.push(`${name} must not be empty`)
    else if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${name} cannot be ${shown(v)}. Expected: ${s.description?.replace(/\.$/, '')}`)
  } else if (typeof v === 'number') {
    if (v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity)) out.push(`${name} must be from ${s.minimum} to ${s.maximum}, not ${v}`)
  } else if (Array.isArray(v)) {
    const min = s.minItems ?? 0, max = s.maxItems ?? Infinity
    if (v.length < min || v.length > max) out.push(`${name} must have ${min} to ${max} items, not ${v.length}`)
    else for (let i = 0; i < v.length && out.length < 5; i++) visit(v[i], s.items!, `${at}[${i}]`, out)
  } else if (typeof v === 'object' && v) {
    const fields = s.properties!, field = (k: string) => (at ? `${at}.${k}` : k)
    for (const k of s.required ?? []) if (!Object.hasOwn(v, k)) out.push(`${field(k)} is required`)
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(fields, k)) visit(x, fields[k], field(k), out)
      else out.push(`${field(k)} is not a known field. Known fields: ${Object.keys(fields).join(', ') || 'none'}`)
    }
  }
}

/** Throws one error that names every wrong field, up to five. */
export function validate(value: unknown, schema: Schema) {
  const out: string[] = []
  visit(value, schema, '', out)
  if (out.length) throw new Error(`${out.slice(0, 5).join('. ')}.`)
}

/** Ties a command's argument type to its body. Checking against the schema is what makes the type true at run time. */
export const command = <A>(name: string, description: string, inputSchema: Schema, run: (args: A) => unknown, traits: Traits = {}): Command =>
  ({ name, description, inputSchema, ...traits, run: async (args: never) => { validate(args, (window.api.web && traits.web && traits.web.inputSchema) || inputSchema); return run(args) } })
