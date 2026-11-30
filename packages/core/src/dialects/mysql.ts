import type { MySqlColumnBuilderBase } from "drizzle-orm/mysql-core"
import type { Dialect } from "@/core/entity"
import { mysqlTable } from "drizzle-orm/mysql-core"

/** MySQL 适配器: 写操作不支持 returning, 写入后按主键回查 */
export const mysqlDialect: Dialect<"mysql"> = {
  kind: "mysql",
  returning: false,
  table: (name, columns) => mysqlTable(name, columns as Record<string, MySqlColumnBuilderBase>),
}
