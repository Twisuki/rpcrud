import type { Column, ColumnBuilderBase, Table } from "drizzle-orm"
import type { z } from "zod"
import type { ActionMap } from "@/core/actions"
import type { CalcProjection, DialectKind, Field, IdentityProjection, Projection, RelationSpec } from "@/core/mark"
import type { ObjectSchema } from "@/core/schemas"
import type {
  DefineOptions,
  Dialect,
  EntityDefinition,
  EntityOperation,
  EntitySchemas,
  FieldMetas,
  Fields,
  TableOf,
} from "@/core/types"
import { z as zod } from "zod"
import { action, transition, validateActions } from "@/core/actions"
import { connect, connected, disconnect } from "@/core/db"
import { createOperations } from "@/core/execute"
import { columnValues, protectedKeys, relationSpecs, resolveFields, validateProjections, validateRelations } from "@/core/fields"
import { filterShape, joinShape, pageShape, payloadShapes, sortShape, validateQuery } from "@/core/inputs"
import { createInstance } from "@/core/instance"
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

/** 关联选项 */
export interface RelationOptions {
  /** 关联列 */
  foreignKey: string
  /** 排序字段 */
  orderBy?: string
  /** 条数上限 */
  limit?: number
}

type AnyTarget = EntityDefinition<any, any, any, any, any>

/** 关联标记: 只存在于类型层 */
type RelationField<TTarget, TKind extends "belongsTo" | "hasMany"> = Field<
  Record<never, never>,
  { relation: RelationSpec & { kind: TKind, target: () => TTarget } }
>

/** 本表持有外键 */
export function belongsTo<TTarget extends AnyTarget>(target: () => TTarget, options: RelationOptions): RelationField<TTarget, "belongsTo"> {
  const value = {}
  mark(value, {
    relation: {
      kind: "belongsTo",
      target,
      foreignKey: options.foreignKey,
      orderBy: options.orderBy,
      limit: options.limit,
    },
  })
  return value as RelationField<TTarget, "belongsTo">
}

/** 目标表持有外键 */
export function hasMany<TTarget extends AnyTarget>(target: () => TTarget, options: RelationOptions): RelationField<TTarget, "hasMany"> {
  const value = {}
  mark(value, {
    relation: {
      kind: "hasMany",
      target,
      foreignKey: options.foreignKey,
      orderBy: options.orderBy,
      limit: options.limit,
    },
  })
  return value as RelationField<TTarget, "hasMany">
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
  define: <
    TName extends string,
    TFields extends Fields,
    TActions extends ActionMap = Record<never, never>,
    TPk extends keyof TFields & string = Extract<keyof TFields, "id">,
  >(
    name: TName,
    fields: TFields,
    actions?: TActions,
    options?: DefineOptions<TFields, TPk>,
  ) => EntityDefinition<TK, TName, TFields, TActions, TPk>
  internal: typeof internal
  writeOnly: typeof writeOnly
  readOnly: typeof readOnly
  request: typeof request
  response: typeof response
  dto: typeof dto
  protect: typeof protect
  from: typeof from
  belongsTo: typeof belongsTo
  hasMany: typeof hasMany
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
    TPk extends keyof TFields & string = Extract<keyof TFields, "id">,
  >(
    name: TName,
    fields: TFields,
    actions: TActions = {} as TActions,
    options: DefineOptions<TFields, TPk> = {},
  ): EntityDefinition<TK, TName, TFields, TActions, TPk> {
    const metas = resolveFields(fields)
    validateProjections(metas)
    validateActions(name, actions, metas, options.primaryStatus)
    validateRelations(name, fields, metas)
    validateQuery(name, options.query, metas)

    const table = dialect.table(name, columnValues(fields, metas) as Record<string, ColumnBuilderBase>) as Table & Record<string, any>
    const relationShapes = Object.fromEntries(
      relationSpecs(fields, metas).map(({ key, spec }) => {
        const base = zod.lazy(() => (spec.target() as unknown as EntityDefinition<any, any, any, any, any>).schema.response)
        return [
          key,
          spec.kind === "hasMany"
            ? zod.array(base).optional()
            : base.optional(),
        ]
      }),
    )
    const schema = buildSchemas(table, fields, metas, protectedKeys(metas), relationShapes) as unknown as EntitySchemas<TK, TName, TFields>

    const primaryKey = (options.primaryKey ?? "id") as TPk
    if (!(primaryKey in fields))
      throw new Error(`primary key "${primaryKey}" is not a field of "${name}"`)
    if (!metas[primaryKey].flags.db)
      throw new Error(`primary key "${primaryKey}" of "${name}" is not a database field`)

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
      query: options.query,
      relations: relationSpecs(fields, metas).map(({ key, spec }) => ({ key, spec })),
    })

    const rowShape = (schema.row as unknown as ObjectSchema).shape
    const createShape = (schema.create as unknown as ObjectSchema).shape
    const patchShape = (schema.patch as unknown as ObjectSchema).shape
    const payload = payloadShapes(fields, metas)
    const keyShape: Record<string, z.ZodType | undefined> = { [primaryKey]: rowShape[primaryKey] }

    function input(op: EntityOperation, action?: string): z.ZodType {
      switch (op) {
        case "get":
        case "remove":
          return rowShape[primaryKey]
        case "list":
          return joinShape({
            ...pageShape(options.query),
            sort: sortShape(options.query),
          })
        case "search":
          return joinShape({
            filter: filterShape(options.query, rowShape),
            ...pageShape(options.query),
            sort: sortShape(options.query),
          })
        case "create": {
          const shape: Record<string, z.ZodType | undefined> = { ...payload }
          for (const field of Object.keys(createShape)) {
            if (metas[field]?.flags.db && metas[field].flags.inbound)
              shape[field] = createShape[field]
          }
          return joinShape(shape)
        }
        case "update": {
          const shape: Record<string, z.ZodType | undefined> = {
            ...keyShape,
            ...payload,
          }
          for (const field of Object.keys(patchShape)) {
            if (metas[field]?.flags.db && metas[field].flags.writable && metas[field].flags.inbound)
              shape[field] = patchShape[field]
          }
          return joinShape(shape)
        }
        default: {
          const definition = (actions as ActionMap)[action ?? ""]
          if (!definition)
            throw new Error(`action "${action ?? ""}" is not defined on "${name}"`)
          const params = definition.params as unknown as { shape?: Record<string, z.ZodType> } | undefined
          const shape: Record<string, z.ZodType | undefined> = { ...keyShape }
          if (params) {
            if (!params.shape)
              throw new Error(`action "${action ?? ""}" of "${name}" must declare an object schema as params`)
            for (const field of Object.keys(params.shape)) {
              if (field === primaryKey)
                throw new Error(`action "${action ?? ""}" of "${name}" declares a params key "${field}" colliding with the primary key`)
              shape[field] = params.shape[field]
            }
          }
          return joinShape(shape)
        }
      }
    }

    function splitInput(values: Record<string, unknown>): { values: Record<string, unknown>, payload: Record<string, unknown> } {
      const columns: Record<string, unknown> = {}
      const extras: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(values)) {
        if (metas[key]?.flags.db)
          columns[key] = value
        else
          extras[key] = value
      }
      return { values: columns, payload: extras }
    }

    const wrap = (row: Record<string, any> | null): any => row
      ? createInstance({
          fields,
          fieldMeta: metas,
          primaryKey,
          update: operations.update,
          dispatch: operations.dispatch,
          remove: operations.remove,
          toDto: operations.toDto,
        }, row)
      : null

    return {
      name,
      table: table as unknown as TableOf<TK, TName, TFields>,
      fields,
      fieldMeta: metas as FieldMetas<TFields>,
      actions,
      primaryKey,
      primaryStatus: options.primaryStatus,
      schema,
      get: (async (id: any) => wrap(await operations.get(id))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["get"],
      query: (async (options: any) => (await operations.query(options)).map(row => wrap(row))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["query"],
      create: (async (input: any) => wrap(await operations.create(input))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["create"],
      update: (async (id: any, patch: any) => wrap(await operations.update(id, patch))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["update"],
      remove: (async (id: any) => wrap(await operations.remove(id))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["remove"],
      dispatch: (async (id: any, action: any, params?: any) => wrap(await operations.dispatch(id, action, params))) as EntityDefinition<TK, TName, TFields, TActions, TPk>["dispatch"],
      populate: (async (rows: readonly any[], keys: readonly string[]) =>
        (await operations.populate([...rows], keys)).map(row => wrap(row))) as unknown as EntityDefinition<TK, TName, TFields, TActions, TPk>["populate"],
      paginate: (async (input: any) => {
        const result = await operations.paginate(input)
        return {
          items: result.items.map((row: any) => wrap(row)),
          total: result.total,
        }
      }) as EntityDefinition<TK, TName, TFields, TActions, TPk>["paginate"],
      queryConfig: options.query,
      input: input as unknown as EntityDefinition<TK, TName, TFields, TActions, TPk>["input"],
      splitInput: splitInput as EntityDefinition<TK, TName, TFields, TActions, TPk>["splitInput"],
      toDto: operations.toDto as EntityDefinition<TK, TName, TFields, TActions, TPk>["toDto"],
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
    belongsTo,
    hasMany,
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
  InstanceOf,
  PatchOf,
  QueryOptions,
  RowOf,
  TableOf,
  TableRow,
  WithOf,
} from "@/core/types"
