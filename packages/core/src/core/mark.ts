import type { ColumnBuilderBase } from "drizzle-orm"
import type { z } from "zod"

declare const brand: unique symbol

/** 范围预设 */
export type ScopeName
  = | "default"
    | "internal"
    | "writeOnly"
    | "readOnly"
    | "request"
    | "response"
    | "dto"

/** 方言 */
export type DialectKind = "pg" | "mysql" | "sqlite"

/** 关联声明 */
export interface RelationSpec {
  /** 方向 */
  kind: "belongsTo" | "hasMany"
  /** 目标实体, 延迟解析 */
  target: () => unknown
  /** 关联列: belongsTo 是本表外键, hasMany 是目标表外键 */
  foreignKey: string
  /** 排序字段 */
  orderBy?: string
  /** 条数上限 */
  limit?: number
}

/** 字段标记 */
export interface FieldMark {
  scope?: ScopeName
  protect?: boolean
  relation?: RelationSpec
}

/** 带标记的字段条目 */
export type Field<T, M extends FieldMark = FieldMark> = T & { readonly [brand]?: M }

/** 取字段条目上的标记 */
export type MarkOf<F> = F extends { readonly [brand]?: infer M extends FieldMark } ? M : FieldMark

/** 投影: 值来自另一个字段, 或由运行时字段算出 */
export interface Projection {
  readonly kind: "identity" | "calc"
  readonly from?: string
  readonly schema?: z.ZodType
  readonly resolve?: (row: Record<string, any>) => unknown
}

/** 恒等投影 */
export type IdentityProjection<S extends string> = Projection & { readonly kind: "identity", readonly from: S }

/** 计算投影 */
export type CalcProjection<S extends z.ZodType> = Projection & { readonly kind: "calc", readonly schema: S }

/** 取恒等投影的源字段名 */
export type IdentityFrom<F> = F extends { readonly kind: "identity", readonly from: infer S extends string } ? S : never

/** 取计算投影的 schema */
export type CalcSchema<F> = F extends { readonly kind: "calc", readonly schema: infer S extends z.ZodType } ? S : never

/** 是否投影 */
export type IsProjection<F> = [IdentityFrom<F>] extends [never]
  ? [CalcSchema<F>] extends [never] ? false : true
  : true

/** 是否裸字段 */
export type IsColumn<F> = F extends ColumnBuilderBase ? true : false

/** 字段的范围预设, 投影缺省为只出 */
export type ScopeOf<F> = MarkOf<F> extends { scope: infer S extends ScopeName }
  ? S
  : IsProjection<F> extends true ? "response" : "default"

/** 是否受保护 */
export type IsProtected<F> = MarkOf<F> extends { protect: true } ? true : false

/** 是否关联 */
export type IsRelation<F> = MarkOf<F> extends { relation: RelationSpec } ? true : false

/** 取关联声明 */
export type RelationOf<F> = MarkOf<F> extends { relation: infer R } ? R : never

/** 范围预设对应的开关 */
export interface FieldFlags {
  db: boolean
  runtime: boolean
  inbound: boolean
  outbound: boolean
  writable: boolean
}

/** 字段解析结果 */
export interface FieldMeta {
  /** 值来源 */
  shape: "column" | "schema" | "projection" | "relation"
  /** 范围预设 */
  scope: ScopeName
  /** 展开后的开关 */
  flags: FieldFlags
  /** 投影的源字段 */
  from?: string
}

const marks = new WeakMap<object, FieldMark>()

const projectionSymbol = Symbol.for("rpcrud:projection")

/** 给字段条目打标记, 与已有标记合并 */
export function mark<T extends object>(value: T, patch: FieldMark): T {
  marks.set(value, {
    ...marks.get(value),
    ...patch,
  })
  return value
}

/** 读字段条目的标记 */
export function readMark(value: object): FieldMark {
  return marks.get(value) ?? {}
}

/** 按范围预设展开开关 */
export function readFlags(scope: ScopeName): FieldFlags {
  switch (scope) {
    case "internal":
      return {
        db: true,
        runtime: true,
        inbound: false,
        outbound: false,
        writable: true,
      }
    case "writeOnly":
      return {
        db: true,
        runtime: true,
        inbound: true,
        outbound: false,
        writable: true,
      }
    case "readOnly":
      return {
        db: true,
        runtime: true,
        inbound: false,
        outbound: true,
        writable: true,
      }
    case "request":
      return {
        db: false,
        runtime: true,
        inbound: true,
        outbound: false,
        writable: false,
      }
    case "response":
      return {
        db: false,
        runtime: true,
        inbound: false,
        outbound: true,
        writable: false,
      }
    case "dto":
      return {
        db: false,
        runtime: true,
        inbound: true,
        outbound: true,
        writable: false,
      }
    default:
      return {
        db: true,
        runtime: true,
        inbound: true,
        outbound: true,
        writable: true,
      }
  }
}

/** 是否列构造器 */
export function isColumnBuilder(value: unknown): value is ColumnBuilderBase {
  const candidate = value as { build?: unknown, setName?: unknown }
  return typeof candidate?.build === "function" && typeof candidate?.setName === "function"
}

/** 是否投影 */
export function isProjection(value: unknown): value is Projection {
  return typeof value === "object" && value !== null && projectionSymbol in value
}

/** 构造恒等投影 */
export function identityProjection(source: string): Projection {
  return {
    ...{ kind: "identity", from: source },
    [projectionSymbol]: true,
  } as unknown as Projection
}

/** 构造计算投影 */
export function calcProjection(schema: z.ZodType, resolve: (row: Record<string, any>) => unknown): Projection {
  return {
    ...{ kind: "calc", schema, resolve },
    [projectionSymbol]: true,
  } as unknown as Projection
}

/** 解析投影的值 */
export function resolveProjection(projection: Projection, row: Record<string, any>): unknown {
  if (projection.kind === "identity")
    return row[projection.from ?? ""]
  return projection.schema
    ? projection.schema.parse(projection.resolve?.(row))
    : undefined
}
