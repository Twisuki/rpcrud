import type { Column, Table } from "drizzle-orm"
import type { ActionMap } from "@/core/actions"
import type { QueryConfig } from "@/core/inputs"
import type { DialectKind, RelationSpec } from "@/core/mark"

import type { ObjectSchema } from "@/core/schemas"
import type { Dialect } from "@/core/types"
import { and, asc, count, desc, eq, gte, inArray, like, lte } from "drizzle-orm"
import { current } from "@/core/db"
import { EndpointError, ErrorCode } from "@/core/error"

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
  /** 列表与检索声明 */
  query?: QueryConfig
  /** 关联声明 */
  relations: Array<{ key: string, spec: RelationSpec }>
}

/** 操作集合, 精确类型由 define 侧收窄 */
export interface Operations {
  get: (id: string | number) => Promise<any>
  query: (options?: { where?: any, orderBy?: any[], limit?: number, offset?: number }) => Promise<any[]>
  create: (input: unknown) => Promise<any>
  update: (id: string | number, patch: Record<string, unknown>) => Promise<any>
  remove: (id: string | number) => Promise<any>
  dispatch: (id: string | number, actionName: string, params?: unknown) => Promise<any>
  populate: (rows: any[], keys: readonly string[]) => Promise<any[]>
  paginate: (input?: PaginateInput) => Promise<{ items: any[], total: number }>
  toDto: (row: unknown) => any
}

/** 分页输入 */
export interface PaginateInput {
  filter?: Record<string, Record<string, unknown>>
  sort?: Array<{ by: string, dir: "asc" | "desc" }>
  page?: number
  size?: number
}

/** 由方言能力决定写操作如何拿回结果 */
export function createOperations(context: OperationContext): Operations {
  const { dialect, table, keyColumn, schema, primaryKey, primaryStatus, name, protectedSet, actions, query: queryConfig, relations } = context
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
      throw new EndpointError(`fields of "${name}" are protected and only writable by actions: ${blocked.join(", ")}`, ErrorCode.protectedField, 409)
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
      throw new EndpointError(`action "${actionName}" is not defined on "${name}"`, ErrorCode.unknownAction, 500)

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
        throw new EndpointError(`action "${actionName}" needs a field or a primaryStatus to migrate`, ErrorCode.invalidAction, 500)
      if (values[field] !== definition.from)
        throw new EndpointError(`action "${actionName}" expects "${definition.from}", got "${String(values[field])}"`, ErrorCode.conflict, 409)
      return applyPatch(id, {
        [field]: definition.to,
        ...(definition.set
          ? definition.set(input)
          : {}),
      })
    }

    if (definition.guard && !definition.guard(values, input))
      throw new EndpointError(`action "${actionName}" was rejected by its guard`, ErrorCode.conflict, 409)
    return applyPatch(id, definition.apply(values, input))
  }

  function buildWhere(filter?: Record<string, Record<string, unknown>>): any {
    const conditions: any[] = []
    for (const [key, operators] of Object.entries(filter ?? {})) {
      const column = table[key]
      if (!column)
        continue
      for (const [operator, value] of Object.entries(operators)) {
        if (value === undefined)
          continue
        if (operator === "eq")
          conditions.push(eq(column, value))
        else if (operator === "in")
          conditions.push(inArray(column, value as any[]))
        else if (operator === "like")
          conditions.push(like(column, `%${String(value)}%`))
        else if (operator === "gte")
          conditions.push(gte(column, value))
        else if (operator === "lte")
          conditions.push(lte(column, value))
      }
    }
    return conditions.length > 0
      ? and(...conditions)
      : undefined
  }

  function buildOrder(sort?: Array<{ by: string, dir: "asc" | "desc" }>): any[] {
    return (sort ?? [])
      .filter(item => table[item.by])
      .map(item => (item.dir === "desc"
        ? desc(table[item.by])
        : asc(table[item.by])))
  }

  async function paginate(input: PaginateInput = {}): Promise<{ items: any[], total: number }> {
    const where = buildWhere(input.filter)
    const order = buildOrder(input.sort)
    const size = input.size ?? queryConfig?.page?.size ?? 20
    const page = input.page ?? 1
    const items = await db()
      .select()
      .from(table)
      .where(where)
      .orderBy(...order)
      .limit(size)
      .offset((page - 1) * size)
    const [{ value }] = await db().select({
      value: count(),
    }).from(table).where(where)
    return {
      items,
      total: Number(value),
    }
  }

  function resolveTarget(key: string): any {
    const relation = relations.find(item => item.key === key)
    if (!relation)
      throw new EndpointError(`relation "${key}" is not declared on "${name}"`, ErrorCode.invalidEndpoint, 500)
    return {
      relation,
      target: relation.spec.target() as any,
    }
  }

  async function populate(rows: any[], keys: readonly string[]): Promise<any[]> {
    let current = rows.map(row => ({ ...row }))
    for (const key of keys) {
      const { relation, target } = resolveTarget(key)
      const spec: RelationSpec = relation.spec

      if (spec.kind === "belongsTo") {
        const ids = [
          ...new Set(current.map(row => row[spec.foreignKey]).filter(value => value !== undefined && value !== null)),
        ]
        if (ids.length === 0)
          continue
        const targetRows = await target.query({
          where: inArray(target.table[target.primaryKey], ids),
        })
        const map = new Map<any, any>(targetRows.map((row: any) => [
          row[target.primaryKey],
          target.toDto(row),
        ]))
        current = current.map(row => ({
          ...row,
          [key]: map.get(row[spec.foreignKey]),
        }))
        continue
      }

      const ids = [
        ...new Set(current.map(row => row[primaryKey])),
      ]
      if (ids.length === 0)
        continue
      const targetRows = await target.query({
        where: inArray(target.table[spec.foreignKey], ids),
        orderBy: spec.orderBy
          ? [
              asc(target.table[spec.orderBy]),
            ]
          : undefined,
      })
      const groups = new Map<any, any[]>()
      for (const row of targetRows) {
        const owner = row[spec.foreignKey]
        const list = groups.get(owner) ?? []
        list.push(target.toDto(row))
        groups.set(owner, list)
      }
      current = current.map((row) => {
        const list = groups.get(row[primaryKey]) ?? []
        return {
          ...row,
          [key]: spec.limit
            ? list.slice(0, spec.limit)
            : list,
        }
      })
    }
    return current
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
    populate,
    paginate,
    toDto,
  }
}
