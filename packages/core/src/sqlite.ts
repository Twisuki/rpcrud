import { createEntity } from "@/core/entity"
import { sqliteDialect } from "@/dialects/sqlite"

/** SQLite 实体原语 */
export const entity = createEntity(sqliteDialect)

export type { Database } from "@/core/db"
export type * from "@/core/entity"
export type { ErrorCodeName } from "@/core/error"
export type * from "@/core/mark"
export { createEndpointApp, endpoint, EndpointError } from "@/endpoint"
export type * from "@/endpoint"
