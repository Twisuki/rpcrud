import type { z } from "zod"
import type { FieldMeta } from "@/core/mark"

type Row = Record<string, any>

/** 单字段状态迁移 */
export interface Transition<P extends z.ZodType = z.ZodType> {
  /** 动作类型 */
  type: "transition"
  /** 起始状态 */
  from: string
  /** 目标状态 */
  to: string
  /** 目标列, 缺省取 primaryStatus */
  field?: string
  /** 迁移参数 */
  params?: P
  /** 迁移同时写入的普通字段 */
  set?: (params: z.output<P>) => Record<string, unknown>
}

/** 多字段联动动作 */
export interface Action<P extends z.ZodType = z.ZodType> {
  /** 动作类型 */
  type: "action"
  /** 动作参数 */
  params?: P
  /** 前置校验 */
  guard?: (row: Row, params: z.output<P>) => boolean
  /** 产生的字段变更 */
  apply: (row: Row, params: z.output<P>) => Record<string, unknown>
}

/** 动作表 */
export type ActionMap = Record<string, Transition | Action>

/** 定义状态迁移 */
export function transition<P extends z.ZodType = z.ZodType>(def: Omit<Transition<P>, "type">): Transition<P> {
  return { type: "transition", ...def }
}

/** 定义多字段动作 */
export function action<P extends z.ZodType = z.ZodType>(def: Omit<Action<P>, "type">): Action<P> {
  return { type: "action", ...def }
}

/** 取动作的入参类型 */
export type ActionInput<A> = A extends { params?: infer P }
  ? P extends z.ZodType ? z.input<P> : undefined
  : undefined

/** 取动作的解析后参数类型 */
export type ActionOutput<A> = A extends { params?: infer P }
  ? P extends z.ZodType ? z.output<P> : undefined
  : undefined

/** 保留的端点操作名 */
const reserved = new Set([
  "get",
  "list",
  "search",
  "create",
  "update",
  "remove",
  "dispatch",
])

/** 校验动作声明 */
export function validateActions(
  name: string,
  actions: ActionMap,
  metas: Record<string, FieldMeta>,
  primaryStatus?: string,
): void {
  if (primaryStatus !== undefined && !metas[primaryStatus])
    throw new Error(`primaryStatus "${primaryStatus}" is not a field of "${name}"`)

  for (const [key, definition] of Object.entries(actions)) {
    if (reserved.has(key))
      throw new Error(`action "${key}" of "${name}" collides with an entity operation`)

    const params = definition.params as { shape?: unknown } | undefined
    if (params && !params.shape)
      throw new Error(`action "${key}" of "${name}" must declare an object schema as params`)

    if (definition.type === "transition") {
      const field = definition.field ?? primaryStatus
      if (!field)
        throw new Error(`action "${key}" of "${name}" needs a field or a primaryStatus to migrate`)
      const meta = metas[field]
      if (!meta)
        throw new Error(`action "${key}" of "${name}" points at missing field "${field}"`)
      if (!meta.flags.db)
        throw new Error(`action "${key}" of "${name}" needs a database field, got "${field}"`)
      continue
    }

    if (typeof definition.apply !== "function")
      throw new TypeError(`action "${key}" of "${name}" needs an apply function`)
  }
}
