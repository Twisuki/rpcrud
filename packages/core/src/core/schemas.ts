import type { Table } from "drizzle-orm"
import type { z } from "zod"
import type { FieldMeta } from "@/core/mark"
import { createInsertSchema, createSelectSchema } from "drizzle-zod"
import { z as zod } from "zod"
import { resolveProjection } from "@/core/mark"

/** 只需要 shape / omit / partial / transform 的对象 schema */
export interface ObjectSchema {
  shape: Record<string, z.ZodType>
  parse: (input: unknown) => unknown
  omit: (mask: Record<string, boolean>) => ObjectSchema
  partial: () => ObjectSchema
  transform: (fn: (row: Record<string, unknown>) => Record<string, unknown>) => ObjectSchema
}

function mask(keys: string[]): Record<string, boolean> {
  return Object.fromEntries(keys.map(key => [key, true]))
}

/** 由表与字段元数据组装四件 schema */
export function buildSchemas(
  table: Table,
  fields: Record<string, unknown>,
  metas: Record<string, FieldMeta>,
  protectedColumns: string[],
  relationShapes: Record<string, z.ZodType> = {},
): { row: ObjectSchema, create: ObjectSchema, patch: ObjectSchema, response: ObjectSchema } {
  const row = createSelectSchema(table) as unknown as ObjectSchema
  const create = createInsertSchema(table) as unknown as ObjectSchema
  const patch = create.omit(mask(protectedColumns)).partial()

  const inputShape: Record<string, z.ZodType> = { ...row.shape }
  for (const [key, meta] of Object.entries(metas)) {
    if (meta.shape === "column" && !meta.flags.outbound && inputShape[key])
      inputShape[key] = inputShape[key].optional()
  }

  const payloadShapes: Record<string, z.ZodType> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (metas[key].shape === "schema")
      payloadShapes[key] = (value as z.ZodType).optional()
  }

  const response = zod.object({
    ...inputShape,
    ...payloadShapes,
    ...relationShapes,
  }).transform((input) => {
    const source = input as Record<string, any>
    const output: Record<string, unknown> = {}
    for (const [key, meta] of Object.entries(metas)) {
      if (meta.shape === "projection" || !meta.flags.outbound)
        continue
      if (key in source)
        output[key] = source[key]
    }
    for (const [key, meta] of Object.entries(metas)) {
      if (meta.shape !== "projection")
        continue
      output[key] = resolveProjection(fields[key] as never, source)
    }
    return output
  }) as unknown as ObjectSchema

  return { row, create, patch, response }
}
