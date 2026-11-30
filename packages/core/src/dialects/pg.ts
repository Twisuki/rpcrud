import type { PgColumnBuilderBase } from "drizzle-orm/pg-core"
import type { Dialect } from "@/core/entity"
import { pgTable } from "drizzle-orm/pg-core"

/** PostgreSQL 适配器 */
export const pgDialect: Dialect<"pg"> = {
  kind: "pg",
  returning: true,
  table: (name, columns) => pgTable(name, columns as Record<string, PgColumnBuilderBase>),
}
