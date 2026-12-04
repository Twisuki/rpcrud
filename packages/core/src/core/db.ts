import type { MySqlDatabase, MySqlQueryResultHKT } from "drizzle-orm/mysql-core"
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { EndpointError, ErrorCode } from "@/core/error"

/** 可绑定的数据库句柄: 任一 drizzle 驱动 */
export type Database
  = | PgDatabase<PgQueryResultHKT, any, any>
    | MySqlDatabase<MySqlQueryResultHKT, any, any, any>
    | BaseSQLiteDatabase<"sync" | "async", any, any, any>

let handle: Database | undefined

/** 绑定默认数据库 */
export function connect(db: Database): void {
  handle = db
}

/** 解绑默认数据库 */
export function disconnect(): void {
  handle = undefined
}

/** 当前数据库, 未绑定时抛错 */
export function current(): Database {
  if (!handle)
    throw new EndpointError("no database bound: call entity.connect(db) before using entity operations", ErrorCode.noDatabase, 500)
  return handle
}

/** 是否已绑定 */
export function connected(): boolean {
  return handle !== undefined
}
