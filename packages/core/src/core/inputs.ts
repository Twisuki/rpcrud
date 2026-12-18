import type { z } from "zod"
import type { FieldMeta } from "@/core/mark"
import { z as zod } from "zod"

/** 过滤算子 */
export type FilterOp = "eq" | "in" | "like" | "gte" | "lte"

/** 列表与检索的声明 */
export interface QueryConfig {
  /** 可过滤字段与算子 */
  filter?: Record<string, FilterOp[]>
  /** 可排序字段 */
  sort?: string[]
  /** 分页缺省与上限 */
  page?: { size?: number, maxSize?: number }
}

/** 校验 query 声明 */
export function validateQuery(name: string, query: QueryConfig | undefined, metas: Record<string, FieldMeta>): void {
  if (!query)
    return
  for (const key of [
    ...Object.keys(query.filter ?? {}),
    ...(query.sort ?? []),
  ]) {
    const meta = metas[key]
    if (!meta)
      throw new Error(`query field "${key}" is not a field of "${name}"`)
    if (!meta.flags.db)
      throw new Error(`query field "${key}" is not a database field of "${name}"`)
    if (!meta.flags.outbound)
      throw new Error(`query field "${key}" of "${name}" is not readable`)
  }
}

/** 载荷字段的 schema, 供入参派生合并 */
export function payloadShapes(fields: Record<string, unknown>, metas: Record<string, FieldMeta>): Record<string, z.ZodType> {
  const shapes: Record<string, z.ZodType> = {}
  for (const [key, value] of Object.entries(fields)) {
    const meta = metas[key]
    if (meta.shape === "schema" && meta.flags.inbound)
      shapes[key] = value as z.ZodType
  }
  return shapes
}

/** 过滤部分 */
export function filterShape(query: QueryConfig | undefined, rowShape: Record<string, z.ZodType>): z.ZodType | undefined {
  if (!query?.filter || Object.keys(query.filter).length === 0)
    return undefined
  const shape: Record<string, z.ZodType> = {}
  for (const [key, ops] of Object.entries(query.filter)) {
    const base = rowShape[key] ?? zod.unknown()
    const fields: Record<string, z.ZodType> = {}
    if (ops.includes("eq"))
      fields.eq = base
    if (ops.includes("in"))
      fields.in = zod.array(base)
    if (ops.includes("like"))
      fields.like = zod.string()
    if (ops.includes("gte"))
      fields.gte = base
    if (ops.includes("lte"))
      fields.lte = base
    shape[key] = zod.object(fields).partial()
  }
  return zod.object(shape).partial().optional()
}

/** 分页字段 */
export function pageShape(query: QueryConfig | undefined): Record<string, z.ZodType> {
  const size = query?.page?.size ?? 20
  const maxSize = query?.page?.maxSize ?? 100
  return {
    page: zod.number().int().min(1).default(1).optional(),
    size: zod.number().int().min(1).max(maxSize).default(size).optional(),
  }
}

/** 排序部分 */
export function sortShape(query: QueryConfig | undefined): z.ZodType | undefined {
  if (!query?.sort || query.sort.length === 0)
    return undefined
  return zod.array(zod.object({
    by: zod.enum(query.sort as [string, ...string[]]),
    dir: zod.enum(["asc", "desc"]).default("asc"),
  })).optional()
}

/** 把若干可选片段拼成对象 schema, 并拒绝未知键 */
export function joinShape(shape: Record<string, z.ZodType | undefined>): z.ZodType {
  const merged: Record<string, z.ZodType> = {}
  for (const [key, value] of Object.entries(shape)) {
    if (value)
      merged[key] = value
  }
  return zod.object(merged).strict()
}
