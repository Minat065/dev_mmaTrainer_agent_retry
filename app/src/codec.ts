export class ShapeError extends Error {}

export type Decoder<T> = (value: unknown, path: string) => T
type Shape = Record<string, Decoder<unknown>>
type Decoded<S extends Shape> = { [K in keyof S]: S[K] extends Decoder<infer T> ? T : never }

function fail(path: string, expected: string): never {
  throw new ShapeError(`${path === '' ? '全体' : path} は${expected}にしてください`)
}

export const text: Decoder<string> = (value, path) => (typeof value === 'string' ? value : fail(path, '文字列'))

export const flag: Decoder<boolean> = (value, path) => (typeof value === 'boolean' ? value : fail(path, '真偽値'))

export const filled:Decoder<string> = (value, path) => {
  const trimmed = text(value, path).trim()
  return trimmed === '' ? fail(path, '空でない文字列') : trimmed
}

export const parsed =
  <T>(parse: (value: unknown) => T | null, expected: string): Decoder<T> =>
  (value, path) =>
    parse(value) ?? fail(path, expected)

export const oneOf = <const T extends string | number>(...allowed: readonly T[]): Decoder<T> =>
  parsed((value) => allowed.find((candidate) => candidate === value) ?? null, `${allowed.join('、')} のどれか`)

export const nullable =
  <T>(decode: Decoder<T>): Decoder<T | null> =>
  (value, path) =>
    value === null ? null : decode(value, path)

export const list =
  <T>(decode: Decoder<T>): Decoder<T[]> =>
  (value, path) =>
    Array.isArray(value) ? value.map((item, index) => decode(item, `${path}[${index}]`)) : fail(path, '配列')

const fields = (value: unknown, path: string): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail(path, 'オブジェクト')

export const record =
  <S extends Shape>(shape: S): Decoder<Decoded<S>> =>
  (value, path) => {
    const source = fields(value, path)
    return Object.fromEntries(
      Object.entries(shape).map(([key, decode]) => [key, decode(source[key], path === '' ? key : `${path}.${key}`)]),
    ) as Decoded<S>
  }

export const tagged =
  <K extends string, V extends Record<string, Shape>>(
    key: K,
    variants: V,
  ): Decoder<{ [N in keyof V]: Record<K, N> & Decoded<V[N]> }[keyof V]> =>
  (value, path) => {
    const tag = fields(value, path)[key]
    const shape = typeof tag === 'string' && Object.hasOwn(variants, tag) ? variants[tag] : undefined
    if (!shape) return fail(path === '' ? key : `${path}.${key}`, `${Object.keys(variants).join('、')} のどれか`)
    return { [key]: tag, ...record(shape)(value, path) } as { [N in keyof V]: Record<K, N> & Decoded<V[N]> }[keyof V]
  }
