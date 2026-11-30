import type { SQLiteColumnBuilderBase } from "drizzle-orm/sqlite-core"
import type { Dialect } from "@/core/entity"
import { sqliteTable } from "drizzle-orm/sqlite-core"

/** SQLite 适配器 */
export const sqliteDialect: Dialect<"sqlite"> = {
  kind: "sqlite",
  returning: true,
  table: (name, columns) => sqliteTable(name, columns as Record<string, SQLiteColumnBuilderBase>),
}
