import type { FieldMeta } from "./mark"
import { resolveProjection } from "./mark"

/** 实例所需的实体能力 */
export interface InstanceHooks {
  /** 字段定义 */
  fields: Record<string, unknown>
  /** 字段元数据 */
  fieldMeta: Record<string, FieldMeta>
  /** 主键字段 */
  primaryKey: string
  /** 落库更新 */
  update: (id: any, patch: any) => Promise<any>
  /** 触发动作 */
  dispatch: (id: any, action: any, params?: any) => Promise<any>
  /** 删除 */
  remove: (id: any) => Promise<any>
  /** 序列化 */
  toDto: (row: any) => any
}

/** 由一行数据构造不可变快照 */
export function createInstance(hooks: InstanceHooks, row: Record<string, any>): any {
  const target: Record<string, any> = { ...row }
  const key = row[hooks.primaryKey]

  for (const [field, meta] of Object.entries(hooks.fieldMeta)) {
    if (meta.shape !== "projection")
      continue
    Object.defineProperty(target, field, {
      get: () => resolveProjection(hooks.fields[field] as never, target),
      enumerable: false,
      configurable: true,
    })
  }

  const wrap = (next: Record<string, any> | null): any => next
    ? createInstance(hooks, next)
    : null

  const methods: Record<string, { value: unknown, enumerable: boolean }> = {
    set: {
      enumerable: false,
      value: (field: string, value: unknown) => {
        const meta = hooks.fieldMeta[field]
        if (meta && meta.flags.db && !meta.flags.writable)
          console.warn(`field "${field}" is protected: writing "${String(value)}" only affects this snapshot, use dispatch to persist`)
        return createInstance(hooks, { ...target, [field]: value })
      },
    },
    update: {
      enumerable: false,
      value: async (patch: Record<string, unknown>) => wrap(await hooks.update(key, patch)),
    },
    dispatch: {
      enumerable: false,
      value: async (action: string, params?: unknown) => wrap(await hooks.dispatch(key, action, params)),
    },
    remove: {
      enumerable: false,
      value: async () => {
        await hooks.remove(key)
      },
    },
    toJSON: {
      enumerable: false,
      value: () => Object.fromEntries(Object.keys(hooks.fieldMeta).map(field => [field, target[field]])),
    },
    toResponse: {
      enumerable: false,
      value: () => hooks.toDto(target),
    },
  }

  Object.defineProperties(target, methods)
  return target
}
