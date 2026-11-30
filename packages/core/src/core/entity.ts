import type { Column, ColumnBuilderBase, Table } from "drizzle-orm"
import type { z } from "zod"
import type { ActionMap } from "@/core/actions"
import type { CalcProjection, DialectKind, Field, IdentityProjection, Projection } from "@/core/mark"
import type {
  DefineOptions,
  Dialect,
  EntityDefinition,
  EntitySchemas,
  FieldMetas,
  Fields,
  TableOf,
} from "@/core/types"
import { action, transition } from "@/core/actions"
import { connect, connected, disconnect } from "@/core/db"
import { createOperations } from "@/core/execute"
import { columnValues, protectedKeys, resolveFields, validateProjections } from "@/core/fields"
import { calcProjection, identityProjection, mark } from "@/core/mark"
import { buildSchemas } from "@/core/schemas"

/** 纯内部字段 */
export function internal<T extends object>(value: T): Field<T, { scope: "internal" }> {
  return mark(value, { scope: "internal" }) as Field<T, { scope: "internal" }>
}

/** 只写字段 */
export function writeOnly<T extends object>(value: T): Field<T, { scope: "writeOnly" }> {
  return mark(value, { scope: "writeOnly" }) as Field<T, { scope: "writeOnly" }>
}

/** 只读字段 */
export function readOnly<T extends object>(value: T): Field<T, { scope: "readOnly" }> {
  return mark(value, { scope: "readOnly" }) as Field<T, { scope: "readOnly" }>
}

/** 只进不出, 不落库 */
export function request<T extends object>(value: T): Field<T, { scope: "request" }> {
  return mark(value, { scope: "request" }) as Field<T, { scope: "request" }>
}

/** 只出不进, 不落库 */
export function response<T extends object>(value: T): Field<T, { scope: "response" }> {
  return mark(value, { scope: "response" }) as Field<T, { scope: "response" }>
}

/** 双向透传, 不落库 */
export function dto<T extends object>(value: T): Field<T, { scope: "dto" }> {
  return mark(value, { scope: "dto" }) as Field<T, { scope: "dto" }>
}

/** 受保护字段: 只能由 action 写库 */
export function protect<T extends object>(value: T): Field<T, { protect: true }> {
  return mark(value, { protect: true }) as Field<T, { protect: true }>
}

/** 恒等投影 */
export function from<S extends string>(source: S): Field<IdentityProjection<S>, { scope: "response" }>
/** 计算投影 */
export function from<S extends z.ZodType>(schema: S, resolve: (row: Record<string, any>) => z.output<S>): Field<CalcProjection<S>, { scope: "response" }>
export function from(source: string | z.ZodType, resolve?: (row: Record<string, any>) => unknown): Field<Projection, { scope: "response" }> {
  const projection = typeof source === "string"
    ? identityProjection(source)
    : calcProjection(source, resolve!)
  return mark(projection, { scope: "response" }) as unknown as Field<Projection, { scope: "response" }>
}

/** 定义实体: 表, 字段元数据, 动作与派生 schema */
export function createEntity<TK extends DialectKind>(dialect: Dialect<TK>): {
  define: <TName extends string, TFields extends Fields, TActions extends ActionMap = Record<never, never>>(
    name: TName,
    fields: TFields,
    actions?: TActions,
    options?: DefineOptions<TFields>,
  ) => EntityDefinition<TK, TName, TFields, TActions>
  internal: typeof internal
  writeOnly: typeof writeOnly
  readOnly: typeof readOnly
  request: typeof request
  response: typeof response
  dto: typeof dto
  protect: typeof protect
  from: typeof from
  transition: typeof transition
  action: typeof action
  connect: typeof connect
  disconnect: typeof disconnect
  connected: typeof connected
} {
  function define<
    TName extends string,
    TFields extends Fields,
    TActions extends ActionMap = Record<never, never>,
  >(
    name: TName,
    fields: TFields,
    actions: TActions = {} as TActions,
    options: DefineOptions<TFields> = {},
  ): EntityDefinition<TK, TName, TFields, TActions> {
    const metas = resolveFields(fields)
    validateProjections(metas)

    const table = dialect.table(name, columnValues(fields, metas) as Record<string, ColumnBuilderBase>) as Table & Record<string, any>
    const schema = buildSchemas(table, fields, metas, protectedKeys(metas)) as unknown as EntitySchemas<TK, TName, TFields>

    const primaryKey = options.primaryKey ?? "id"
    if (!(primaryKey in fields))
      throw new Error(`primary key "${primaryKey}" is not a field of "${name}"`)

    const operations = createOperations({
      dialect,
      table,
      keyColumn: table[primaryKey] as Column,
      schema: schema as never,
      primaryKey,
      primaryStatus: options.primaryStatus,
      name,
      protectedSet: new Set(protectedKeys(metas)),
      actions: actions as ActionMap,
    })

    return {
      name,
      table: table as unknown as TableOf<TK, TName, TFields>,
      fields,
      fieldMeta: metas as FieldMetas<TFields>,
      actions,
      primaryKey,
      primaryStatus: options.primaryStatus,
      schema,
      get: operations.get as EntityDefinition<TK, TName, TFields, TActions>["get"],
      query: operations.query as EntityDefinition<TK, TName, TFields, TActions>["query"],
      create: operations.create as EntityDefinition<TK, TName, TFields, TActions>["create"],
      update: operations.update as EntityDefinition<TK, TName, TFields, TActions>["update"],
      remove: operations.remove as EntityDefinition<TK, TName, TFields, TActions>["remove"],
      dispatch: operations.dispatch as EntityDefinition<TK, TName, TFields, TActions>["dispatch"],
      toDto: operations.toDto as EntityDefinition<TK, TName, TFields, TActions>["toDto"],
    }
  }

  return {
    define,
    internal,
    writeOnly,
    readOnly,
    request,
    response,
    dto,
    protect,
    from,
    transition,
    action,
    connect,
    disconnect,
    connected,
  }
}

export { action, transition }
export type { Action, ActionMap, Transition } from "@/core/actions"
export type { Field, FieldFlags, FieldMark, Projection, ScopeName } from "@/core/mark"

export type {
  CreateOf,
  DefineOptions,
  Dialect,
  DtoOf,
  EntityDefinition,
  EntitySchemas,
  FieldMetas,
  Fields,
  PatchOf,
  QueryOptions,
  RowOf,
  TableOf,
  TableRow,
} from "@/core/types"
