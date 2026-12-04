import { createEntity } from "@/core/entity"
import { pgDialect } from "@/dialects/pg"

/** PostgreSQL 实体原语 */
export const entity = createEntity(pgDialect)

export type { Database } from "@/core/db"
export type * from "@/core/entity"
export type { ErrorCodeName } from "@/core/error"
export type * from "@/core/mark"
export { createEndpointApp, endpoint, EndpointError } from "@/endpoint"
export type * from "@/endpoint"
