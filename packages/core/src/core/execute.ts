import type { Column, Table } from "drizzle-orm"
import type { ActionMap } from "@/core/actions"
import type { DialectKind } from "@/core/mark"
import type { ObjectSchema } from "@/core/schemas"
import type { Dialect } from "@/core/types"
import { eq } from "drizzle-orm"
import { current } from "@/core/db"

/** 执行上下文: 由 define 组装后交给操作层 */
export interface OperationContext {
  /** 方言 */
  dialect: Dialect<DialectKind>
  /** 表 */
  table: Table & Record<string, any>
  /** 主键列 */
  keyColumn: Column
  /** 派生 schema */
  schema: { create: ObjectSchema, patch: ObjectSchema, response: ObjectSchema }
  /** 主键字段名 */
  primaryKey: string
  /** transition 缺省写入的状态字段 */
  primaryStatus?: string
  /** 实体名 */
  name: string
  /** 受保护字段 */
  protectedSet: Set<string>
  /** 动作表 */
  actions: ActionMap
}

/** 操作集合, 精确类型由 define 侧收窄 */
export interface Operations {
  get: (id: string | number) => Promise<any>
  query: (options?: { where?: any, orderBy?: any[], limit?: number, offset?: number }) => Promise<any[]>
  create: (input: unknown) => Promise<any>
  update: (id: string | number, patch: Record<string, unknown>) => Promise<any>
  remove: (id: string | number) => Promise<any>
  dispatch: (id: string | number, actionName: string, params?: unknown) => Promise<any>
  toDto: (row: unknown) => any
}

/** 由方言能力决定写操作如何拿回结果 */
export function createOperations(context: OperationContext): Operations {
  const { dialect, table, keyColumn, schema, primaryKey, primaryStatus, name, protectedSet, actions } = context
  const db = (): any => current()

  async function get(id: string | number): Promise<any> {
    const rows = await db().select().from(table).where(eq(keyColumn, id)).limit(1)
    return rows[0] ?? null
  }

  async function applyPatch(id: string | number, values: Record<string, unknown>): Promise<any> {
    if (Object.keys(values).length === 0)
      return get(id)
    const statement = db().update(table).set(values).where(eq(keyColumn, id))
    if (dialect.returning) {
      const rows = await statement.returning()
      return rows[0] ?? null
    }
    await statement
    return get(id)
  }

  async function query(options: { where?: any, orderBy?: any[], limit?: number, offset?: number } = {}): Promise<any[]> {
    return await db()
      .select()
      .from(table)
      .where(options.where)
      .orderBy(...(options.orderBy ?? []))
      .limit(options.limit ?? Number.MAX_SAFE_INTEGER)
      .offset(options.offset ?? 0)
  }

  async function create(input: unknown): Promise<any> {
    const values = schema.create.parse(input) as Record<string, unknown>
    const statement = db().insert(table).values(values)
    if (dialect.returning) {
      const rows = await statement.returning()
      return rows[0]
    }
    const given = values[primaryKey]
    if (given !== undefined) {
      await statement
      return get(given as string | number)
    }
    const [key] = await statement.$returningId() as Array<Record<string, string | number>>
    return get(key[primaryKey])
  }

  async function update(id: string | number, patch: Record<string, unknown>): Promise<any> {
    const blocked = Object.keys(patch).filter(key => protectedSet.has(key))
    if (blocked.length > 0)
      throw new Error(`fields of "${name}" are protected and only writable by actions: ${blocked.join(", ")}`)
    return applyPatch(id, schema.patch.parse(patch) as Record<string, unknown>)
  }

  async function remove(id: string | number): Promise<any> {
    if (dialect.returning) {
      const rows = await db().delete(table).where(eq(keyColumn, id)).returning()
      return rows[0] ?? null
    }
    const existing = await get(id)
    await db().delete(table).where(eq(keyColumn, id))
    return existing
  }

  async function dispatch(id: string | number, actionName: string, params?: unknown): Promise<any> {
    const definition = actions[actionName]
    if (!definition)
      throw new Error(`action "${actionName}" is not defined on "${name}"`)

    const row = await get(id)
    if (!row)
      return null

    const input = definition.params
      ? definition.params.parse(params)
      : params
    const values = row as Record<string, any>

    if (definition.type === "transition") {
      const field = definition.field ?? primaryStatus
      if (!field)
        throw new Error(`action "${actionName}" needs a field or a primaryStatus to migrate`)
      if (values[field] !== definition.from)
        throw new Error(`action "${actionName}" expects "${definition.from}", got "${String(values[field])}"`)
      return applyPatch(id, {
        [field]: definition.to,
        ...(definition.set
          ? definition.set(input)
          : {}),
      })
    }

    if (definition.guard && !definition.guard(values, input))
      throw new Error(`action "${actionName}" was rejected by its guard`)
    return applyPatch(id, definition.apply(values, input))
  }

  function toDto(row: unknown): any {
    return schema.response.parse(row)
  }

  return {
    get,
    query,
    create,
    update,
    remove,
    dispatch,
    toDto,
  }
}
