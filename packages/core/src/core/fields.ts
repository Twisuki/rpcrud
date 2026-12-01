import type { FieldMeta } from "@/core/mark"
import { isColumnBuilder, isProjection, readFlags, readMark } from "@/core/mark"

/** 判定字段的值来源 */
export function shapeOf(value: unknown): FieldMeta["shape"] {
  if (isProjection(value))
    return "projection"
  if (readMark(value as object).relation)
    return "relation"
  return isColumnBuilder(value)
    ? "column"
    : "schema"
}

/** 解析单个字段, 校验来源与范围的组合 */
export function resolveField(key: string, value: unknown): FieldMeta {
  const mark = readMark(value as object)
  const shape = shapeOf(value)
  const scope = mark.scope ?? (shape === "projection"
    ? "response"
    : "default")

  if (shape === "schema" && mark.scope === undefined)
    throw new Error(`field "${key}" has no scope: non-database fields need an explicit scope`)
  if (shape === "column" && ["request", "response", "dto"].includes(scope))
    throw new Error(`field "${key}" is a database field and cannot use the "${scope}" scope`)
  if (shape === "schema" && ["writeOnly", "readOnly"].includes(scope))
    throw new Error(`field "${key}" is not a database field and cannot use the "${scope}" scope`)
  if (shape === "projection" && scope !== "response")
    throw new Error(`field "${key}" is a projection and can only use the "response" scope`)
  if (shape === "relation" && mark.scope !== undefined)
    throw new Error(`field "${key}" is a relation and cannot carry a scope`)

  const flags = {
    ...readFlags(shape === "relation"
      ? "response"
      : scope),
  }
  if (shape === "projection")
    flags.runtime = false
  if (shape === "relation") {
    flags.db = false
    flags.inbound = false
    flags.writable = false
  }
  if (mark.protect) {
    if (!flags.db)
      throw new Error(`field "${key}" is not a database field and cannot be protected`)
    flags.writable = false
  }

  return {
    shape,
    scope: shape === "relation"
      ? "response"
      : scope,
    flags,
    from: isProjection(value)
      ? value.from
      : undefined,
  }
}

/** 校验关联声明, 只看本表信息 */
export function validateRelations(
  name: string,
  fields: Record<string, unknown>,
  metas: Record<string, FieldMeta>,
): void {
  for (const [key, meta] of Object.entries(metas)) {
    if (meta.shape !== "relation")
      continue
    const spec = readMark(fields[key] as object).relation
    if (!spec)
      throw new Error(`field "${key}" of "${name}" is missing its relation declaration`)
    if (spec.kind === "belongsTo") {
      const source = metas[spec.foreignKey]
      if (!source)
        throw new Error(`relation "${key}" of "${name}" points at missing field "${spec.foreignKey}"`)
      if (!source.flags.db)
        throw new Error(`relation "${key}" of "${name}" needs a database field, got "${spec.foreignKey}"`)
    }
  }
}

/** 列出关联 */
export function relationSpecs(
  fields: Record<string, unknown>,
  metas: Record<string, FieldMeta>,
): Array<{ key: string, spec: import("./mark").RelationSpec, target: string }> {
  const list: Array<{ key: string, spec: import("./mark").RelationSpec, target: string }> = []
  for (const [key, meta] of Object.entries(metas)) {
    if (meta.shape !== "relation")
      continue
    const spec = readMark(fields[key] as object).relation!
    list.push({ key, spec, target: spec.target.name })
  }
  return list
}

/** 校验投影依赖 */
export function validateProjections(metas: Record<string, FieldMeta>): void {
  for (const [key, meta] of Object.entries(metas)) {
    if (meta.shape !== "projection" || !meta.from)
      continue
    const source = metas[meta.from]
    if (!source)
      throw new Error(`field "${key}" projects from missing field "${meta.from}"`)
    if (source.shape === "projection")
      throw new Error(`field "${key}" projects from another projection "${meta.from}"`)
    if (!source.flags.runtime)
      throw new Error(`field "${key}" projects from "${meta.from}" which has no runtime value`)
  }
}

/** 收集落库字段 */
export function columnValues(fields: Record<string, unknown>, metas: Record<string, FieldMeta>): Record<string, unknown> {
  const columns: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (metas[key].shape === "column")
      columns[key] = value
  }
  return columns
}

/** 落库且不可写的字段 */
export function protectedKeys(metas: Record<string, FieldMeta>): string[] {
  return Object.entries(metas)
    .filter(([, meta]) => meta.flags.db && !meta.flags.writable)
    .map(([key]) => key)
}

/** 解析全部字段 */
export function resolveFields(fields: Record<string, unknown>): Record<string, FieldMeta> {
  const metas: Record<string, FieldMeta> = {}
  for (const [key, value] of Object.entries(fields)) {
    metas[key] = resolveField(key, value)
  }
  return metas
}
