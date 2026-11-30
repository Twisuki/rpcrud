import type { CreateOf, DtoOf, PatchOf } from "@/mysql"
import { getTableColumns, getTableName, isTable } from "drizzle-orm"
import { int, text } from "drizzle-orm/mysql-core"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { entity } from "@/mysql"

function defineUser() {
  return entity.define("users", {
    id: int("id").autoincrement().primaryKey(),
    name: text("name").notNull(),
    passwordHash: entity.internal(text("password_hash").notNull()),
    status: entity.protect(entity.readOnly(text("status").notNull().default("pending"))),
    isAdmin: entity.response(z.boolean()),
    enabled: int("enabled").notNull().default(1),
  })
}

describe("mysql", () => {
  it("用 mysql 列构件建表", () => {
    const User = defineUser()
    const columns = getTableColumns(User.table)

    expect(isTable(User.table)).toBe(true)
    expect(getTableName(User.table)).toBe("users")
    expect(Object.keys(columns)).toEqual([
      "id",
      "name",
      "passwordHash",
      "status",
      "enabled",
    ])
    expect(User.fieldMeta.isAdmin.flags).toMatchObject({ db: false, outbound: true })
  })

  it("类型按方言推导", () => {
    type User = ReturnType<typeof defineUser>
    type Create = CreateOf<"mysql", User["name"], User["fields"]>
    type Patch = PatchOf<"mysql", User["name"], User["fields"]>
    type Dto = DtoOf<"mysql", User["name"], User["fields"]>

    const create: Create = { name: "a", passwordHash: "h" }
    const patch: Patch = { name: "b" }
    const dto: Dto = {
      id: 1,
      name: "a",
      status: "pending",
      enabled: 1,
      isAdmin: false,
    }

    // @ts-expect-error 受保护字段不可经 update 写入
    const withProtected: Patch = { status: "active" }
    // @ts-expect-error internal 字段不属于 DTO
    const withInternal: Dto = { ...dto, passwordHash: "h" }

    expect([create, patch, dto]).toHaveLength(3)
    expect(withProtected).toEqual({ status: "active" })
    expect(withInternal).toMatchObject({ name: "a" })
  })
})
