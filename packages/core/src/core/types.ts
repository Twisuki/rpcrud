import type { BuildColumns, ColumnBuilderBase, SQL, Table } from "drizzle-orm"
import type { MySqlTableWithColumns } from "drizzle-orm/mysql-core"
import type { PgTableWithColumns } from "drizzle-orm/pg-core"
import type { SQLiteTableWithColumns } from "drizzle-orm/sqlite-core"
import type { z } from "zod"
import type { ActionInput, ActionMap } from "@/core/actions"
import type { PaginateInput } from "@/core/execute"
import type { QueryConfig } from "@/core/inputs"
import type { CalcSchema, DialectKind, FieldMeta, IdentityFrom, IsColumn, IsProjection, IsProtected, IsRelation, RelationOf, ScopeName, ScopeOf } from "@/core/mark"

/** 方言适配器 */
export interface Dialect<TK extends DialectKind> {
  /** 方言 */
  readonly kind: TK
  /** 写操作是否支持 returning */
  readonly returning: boolean
  /** 建表工厂 */
  readonly table: (name: string, columns: Record<string, ColumnBuilderBase>) => Table
}

export type Fields = Record<string, unknown>

export type ColumnFields<TFields> = { [K in keyof TFields as IsColumn<TFields[K]> extends true ? K : never]: TFields[K] }
export type NonColumnFields<TFields> = { [K in keyof TFields as IsColumn<TFields[K]> extends true ? never : K]: TFields[K] }
export type PayloadFields<TFields> = {
  [K in keyof NonColumnFields<TFields> as IsProjection<NonColumnFields<TFields>[K]> extends true
    ? never
    : IsRelation<NonColumnFields<TFields>[K]> extends true ? never : K]: NonColumnFields<TFields>[K]
}
export type ProjectionFields<TFields> = {
  [K in keyof NonColumnFields<TFields> as IsProjection<NonColumnFields<TFields>[K]> extends true ? K : never]: NonColumnFields<TFields>[K]
}

export type ColumnsOf<TFields> = ColumnFields<TFields> extends Record<string, ColumnBuilderBase> ? ColumnFields<TFields> : never

/** 由字段定义生成的表 */
export type TableOf<TK extends DialectKind, TName extends string, TFields extends Fields> = TK extends "pg"
  ? PgTableWithColumns<{
    name: TName
    schema: undefined
    columns: BuildColumns<TName, ColumnsOf<TFields>, "pg">
    dialect: "pg"
  }>
  : TK extends "mysql"
    ? MySqlTableWithColumns<{
      name: TName
      schema: undefined
      columns: BuildColumns<TName, ColumnsOf<TFields>, "mysql">
      dialect: "mysql"
    }>
    : SQLiteTableWithColumns<{
      name: TName
      schema: undefined
      columns: BuildColumns<TName, ColumnsOf<TFields>, "sqlite">
      dialect: "sqlite"
    }>

export type TableRow<TTable> = TTable extends { $inferSelect: infer R } ? R : never
export type TableInsert<TTable> = TTable extends { $inferInsert: infer R } ? R : never

export type FlagsOf<S extends ScopeName> = S extends "internal"
  ? { db: true, inbound: false, outbound: false }
  : S extends "writeOnly"
    ? { db: true, inbound: true, outbound: false }
    : S extends "readOnly"
      ? { db: true, inbound: false, outbound: true }
      : S extends "request"
        ? { db: false, inbound: true, outbound: false }
        : S extends "response"
          ? { db: false, inbound: false, outbound: true }
          : S extends "dto"
            ? { db: false, inbound: true, outbound: true }
            : { db: true, inbound: true, outbound: true }

export type OutboundKeys<TFields> = {
  [K in keyof TFields]: FlagsOf<ScopeOf<TFields[K]>> extends { outbound: true } ? K : never
}[keyof TFields]

export type ProtectedOf<TFields, K> = K extends unknown
  ? K extends keyof TFields
    ? IsProtected<TFields[K]> extends true ? K : never
    : never
  : never

type PatchKeyOf<TFields, K> = K extends unknown
  ? K extends keyof TFields
    ? IsColumn<TFields[K]> extends true
      ? IsProtected<TFields[K]> extends true ? never : K
      : never
    : never
  : never

export type PatchKeys<TFields> = PatchKeyOf<TFields, keyof TFields>

export type PayloadValue<F> = F extends z.ZodType ? z.output<F> : never

/** 载荷携带的字段 */
export type PayloadOf<TFields> = {
  [K in keyof PayloadFields<TFields>]: PayloadValue<PayloadFields<TFields>[K]>
}

/** 运行时行: 数据库行加载荷字段 */
export type RowOf<TK extends DialectKind, TName extends string, TFields extends Fields>
  = TableRow<TableOf<TK, TName, TFields>> & PayloadOf<TFields>

export type ProjectionValue<TRow, F> = [IdentityFrom<F>] extends [never]
  ? CalcSchema<F> extends z.ZodType ? z.output<CalcSchema<F>> : never
  : IdentityFrom<F> extends keyof TRow ? TRow[IdentityFrom<F>] : never

/** 投影字段 */
export type ProjectionsOf<TRow, TFields> = {
  [K in keyof ProjectionFields<TFields>]: ProjectionValue<TRow, ProjectionFields<TFields>[K]>
}

/** 关联键 */
export type RelationKeys<TFields> = {
  [K in keyof TFields]: IsRelation<TFields[K]> extends true ? K : never
}[keyof TFields]

/** 关联值: 目标的 DTO, hasMany 为数组 */
export type RelationValueOf<F> = RelationOf<F> extends { kind: "hasMany", target: () => infer T }
  ? Array<T extends EntityDefinition<infer TK, infer TN, infer TF, any, any> ? DtoOf<TK, TN, TF> : never>
  : RelationOf<F> extends { target: () => infer T }
    ? T extends EntityDefinition<infer TK, infer TN, infer TF, any, any> ? DtoOf<TK, TN, TF> : never
    : never

/** 关联字段, 未加载时缺省 */
export type RelationsOf<TFields> = {
  [K in RelationKeys<TFields>]?: RelationValueOf<TFields[K]>
}

/** 输出 DTO */
export type DtoOf<TK extends DialectKind, TName extends string, TFields extends Fields>
  = Pick<RowOf<TK, TName, TFields>, OutboundKeys<TFields> & keyof RowOf<TK, TName, TFields>>
    & ProjectionsOf<RowOf<TK, TName, TFields>, TFields>
    & RelationsOf<TFields>

/** 已加载的关联收窄为必填 */
export type WithOf<TDto, TKeys extends readonly string[]>
  = TDto & Required<Pick<TDto, TKeys[number] & keyof TDto>>

/** 创建载荷 */
export type CreateOf<TK extends DialectKind, TName extends string, TFields extends Fields>
  = TableInsert<TableOf<TK, TName, TFields>>

/** 更新载荷 */
export type PatchOf<TK extends DialectKind, TName extends string, TFields extends Fields> = Partial<{
  [K in PatchKeys<TFields>]: K extends keyof CreateOf<TK, TName, TFields> ? CreateOf<TK, TName, TFields>[K] : never
}>

/** 字段元数据 */
export type FieldMetas<TFields> = { [K in keyof TFields]: FieldMeta }

/** 派生 schema */
export interface EntitySchemas<TK extends DialectKind, TName extends string, TFields extends Fields> {
  /** 数据库完整行 */
  readonly row: z.ZodType<TableRow<TableOf<TK, TName, TFields>>>
  /** 创建载荷 */
  readonly create: z.ZodType<CreateOf<TK, TName, TFields>>
  /** 更新载荷 */
  readonly patch: z.ZodType<PatchOf<TK, TName, TFields>>
  /** 输出载荷 */
  readonly response: z.ZodType<DtoOf<TK, TName, TFields>, RowOf<TK, TName, TFields>>
}

/** 查询选项 */
export interface QueryOptions {
  /** 过滤条件 */
  where?: SQL<unknown>
  /** 排序 */
  orderBy?: SQL[]
  /** 条数上限 */
  limit?: number
  /** 偏移 */
  offset?: number
}

/** 实体操作 */
export type EntityOperation = "get" | "list" | "search" | "create" | "update" | "remove" | "dispatch"

/** 实体定义选项 */
export interface DefineOptions<TFields extends Fields, TPk extends keyof TFields & string = Extract<keyof TFields, "id">> {
  /** 主键字段, 缺省 id */
  primaryKey?: TPk
  /** transition 省略 field 时写入的状态字段 */
  primaryStatus?: keyof TFields & string
  /** 列表与检索的声明 */
  query?: QueryConfig
}

/** 主键值 */
export type PkValue<TK extends DialectKind, TName extends string, TFields extends Fields, TPk extends keyof TFields & string>
  = TableRow<TableOf<TK, TName, TFields>>[TPk & keyof TableRow<TableOf<TK, TName, TFields>>]

type InboundColumnKeys<TFields, K> = K extends unknown
  ? K extends keyof TFields
    ? IsColumn<TFields[K]> extends true
      ? FlagsOf<ScopeOf<TFields[K]>> extends { db: true, inbound: true } ? K : never
      : never
    : never
  : never

type WritableInboundColumnKeys<TFields, K> = K extends unknown
  ? K extends InboundColumnKeys<TFields, K> ? K extends ProtectedOf<TFields, K> ? never : K : never
  : never

type InboundPayloadKeys<TFields, K> = K extends unknown
  ? K extends keyof TFields
    ? IsColumn<TFields[K]> extends true
      ? never
      : FlagsOf<ScopeOf<TFields[K]>> extends { inbound: true } ? K : never
    : never
  : never

/** 载荷入参 */
export type PayloadInputOf<TFields> = {
  [K in InboundPayloadKeys<TFields, keyof TFields>]: PayloadValue<TFields[K]>
}

/** 创建入参 */
export type CreateInputOf<TK extends DialectKind, TName extends string, TFields extends Fields>
  = Pick<CreateOf<TK, TName, TFields>, InboundColumnKeys<TFields, keyof TFields> & keyof CreateOf<TK, TName, TFields>>
    & PayloadInputOf<TFields>

/** 更新入参 */
export type UpdateInputOf<TK extends DialectKind, TName extends string, TFields extends Fields, TPk extends keyof TFields & string>
  = { [K in TPk]: PkValue<TK, TName, TFields, TPk> }
    & Partial<Pick<CreateOf<TK, TName, TFields>, WritableInboundColumnKeys<TFields, keyof TFields> & keyof CreateOf<TK, TName, TFields>>>
    & Partial<PayloadInputOf<TFields>>

/** 列表入参 */
export interface ListInput {
  /** 页码 */
  page?: number
  /** 每页条数 */
  size?: number
  /** 排序 */
  sort?: Array<{ by: string, dir: "asc" | "desc" }>
}

/** 检索入参 */
export interface SearchInput extends ListInput {
  /** 过滤条件 */
  filter?: Record<string, Record<string, unknown>>
}

/** 动作入参 */
export type DispatchInputOf<TActions extends ActionMap, TAction extends keyof TActions & string, TPk extends string, TPkValue>
  = { [K in TPk]: TPkValue }
    & (ActionInput<TActions[TAction]> extends undefined ? unknown : ActionInput<TActions[TAction]>)

/** 入参 schema */
export interface EntityInput<TK extends DialectKind, TName extends string, TFields extends Fields, TActions extends ActionMap, TPk extends keyof TFields & string> {
  (op: "get" | "remove"): z.ZodType<PkValue<TK, TName, TFields, TPk>>
  (op: "list"): z.ZodType<ListInput>
  (op: "search"): z.ZodType<SearchInput>
  (op: "create"): z.ZodType<CreateInputOf<TK, TName, TFields>>
  (op: "update"): z.ZodType<UpdateInputOf<TK, TName, TFields, TPk>>
  <TAction extends keyof TActions & string>(op: "dispatch", action: TAction): z.ZodType<DispatchInputOf<TActions, TAction, TPk, PkValue<TK, TName, TFields, TPk>>>
}

/** 实例 */
export type InstanceOf<TK extends DialectKind, TName extends string, TFields extends Fields, TActions extends ActionMap, TPk extends keyof TFields & string>
  = RowOf<TK, TName, TFields>
    & ProjectionsOf<RowOf<TK, TName, TFields>, TFields>
    & RelationsOf<TFields>
    & {
      /** 改内存快照, 受保护字段会提示 */
      set: (field: string, value: unknown) => InstanceOf<TK, TName, TFields, TActions, TPk>
      /** 落库更新, 返回新快照 */
      update: (patch: PatchOf<TK, TName, TFields>) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk>>
      /** 触发动作, 返回新快照 */
      dispatch: <TAction extends keyof TActions & string>(
        action: TAction,
        params?: ActionInput<TActions[TAction]>,
      ) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk>>
      /** 删除自身 */
      remove: () => Promise<void>
      /** 全部运行时字段 */
      toJSON: () => Record<string, unknown>
      /** 传输层 DTO */
      toResponse: () => DtoOf<TK, TName, TFields>
    }

/** 实体定义 */
export interface EntityDefinition<TK extends DialectKind, TName extends string, TFields extends Fields, TActions extends ActionMap = Record<never, never>, TPk extends keyof TFields & string = Extract<keyof TFields, "id">> {
  /** 表名 */
  readonly name: TName
  /** 表 */
  readonly table: TableOf<TK, TName, TFields>
  /** 字段定义 */
  readonly fields: TFields
  /** 字段元数据 */
  readonly fieldMeta: FieldMetas<TFields>
  /** 动作表 */
  readonly actions: TActions
  /** 主键字段 */
  readonly primaryKey: TPk
  /** transition 缺省写入的状态字段 */
  readonly primaryStatus: (keyof TFields & string) | undefined
  /** 派生 schema */
  readonly schema: EntitySchemas<TK, TName, TFields>
  /** 列表与检索的声明 */
  readonly queryConfig: QueryConfig | undefined
  /** 按操作派生入参 */
  input: EntityInput<TK, TName, TFields, TActions, TPk>
  /** 拆分入参为落库值与载荷 */
  splitInput: (input: Record<string, unknown>) => { values: Record<string, unknown>, payload: Record<string, unknown> }
  /** 加载关联 */
  populate: (rows: ReadonlyArray<RowOf<TK, TName, TFields>>, keys: ReadonlyArray<RelationKeys<TFields> & string>)
  => Promise<Array<InstanceOf<TK, TName, TFields, TActions, TPk>>>
  /** 分页检索 */
  paginate: (input?: PaginateInput) => Promise<{ items: Array<InstanceOf<TK, TName, TFields, TActions, TPk>>, total: number }>
  /** 按主键取一条 */
  get: (id: PkValue<TK, TName, TFields, TPk>) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk> | null>
  /** 按条件查询 */
  query: (options?: QueryOptions) => Promise<Array<InstanceOf<TK, TName, TFields, TActions, TPk>>>
  /** 创建一行 */
  create: (input: CreateOf<TK, TName, TFields>) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk>>
  /** 按主键部分更新 */
  update: (id: PkValue<TK, TName, TFields, TPk>, patch: PatchOf<TK, TName, TFields>) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk> | null>
  /** 按主键删除 */
  remove: (id: PkValue<TK, TName, TFields, TPk>) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk> | null>
  /** 触发动作 */
  dispatch: <TAction extends keyof TActions & string>(
    id: PkValue<TK, TName, TFields, TPk>,
    action: TAction,
    params?: ActionInput<TActions[TAction]>,
  ) => Promise<InstanceOf<TK, TName, TFields, TActions, TPk> | null>
  /** 序列化为 DTO */
  toDto: (row: TableRow<TableOf<TK, TName, TFields>>) => DtoOf<TK, TName, TFields>
}
