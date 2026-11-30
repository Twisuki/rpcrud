import type { DtoOf, PatchOf, RowOf } from "@/pg"
import { getTableColumns, getTableName, isTable } from "drizzle-orm"
import { serial, text, timestamp } from "drizzle-orm/pg-core"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { entity } from "@/pg"

function defineUser() {
  return entity.define(
    "users",
    {
      id: serial("id").primaryKey(),
      name: text("name").notNull(),
      expired_at: timestamp("expired_at"),

      passwordHash: entity.internal(text("password_hash").notNull()),
      status: entity.protect(entity.readOnly(text("status").notNull().default("pending"))),
      token: entity.writeOnly(text("token")),

      password: entity.request(z.string().min(8)),
      isAdmin: entity.response(z.boolean()),
      avatar: entity.dto(z.string().url()),

      suspend_reason: entity.internal(text("suspend_reason")),
      suspendReason: entity.from("suspend_reason"),
      expired: entity.from(z.boolean(), row => row.expired_at !== null && row.expired_at <= new Date(0)),
    },
    {
      activate: entity.transition({ from: "pending", to: "active" }),
    },
    { primaryStatus: "status" },
  )
}

describe("entity - 定义", () => {
  it("标记返回同一个条目", () => {
    const builder = text("status").notNull()
    expect(entity.internal(builder)).toBe(builder)
    expect(entity.readOnly(builder)).toBe(builder)
    expect(entity.protect(builder)).toBe(builder)
  })

  it("表只含落库字段, 且数据库字段名不被装饰影响", () => {
    const UserEntity = defineUser()
    const columns = getTableColumns(UserEntity.table)

    expect(isTable(UserEntity.table)).toBe(true)
    expect(getTableName(UserEntity.table)).toBe("users")
    expect(Object.keys(columns)).toEqual([
      "id",
      "name",
      "expired_at",
      "passwordHash",
      "status",
      "token",
      "suspend_reason",
    ])
    expect(columns.passwordHash.name).toBe("password_hash")
  })

  it("字段元数据记录来源与开关", () => {
    const UserEntity = defineUser()

    expect(UserEntity.fieldMeta.passwordHash).toMatchObject({ shape: "column", scope: "internal" })
    expect(UserEntity.fieldMeta.status.flags).toMatchObject({ db: true, outbound: true, writable: false })
    expect(UserEntity.fieldMeta.token.flags).toMatchObject({ db: true, inbound: true, outbound: false })
    expect(UserEntity.fieldMeta.password.flags).toMatchObject({ db: false, inbound: true, outbound: false })
    expect(UserEntity.fieldMeta.suspendReason).toMatchObject({ shape: "projection", from: "suspend_reason" })
    expect(UserEntity.fieldMeta.expired.flags).toMatchObject({ db: false, runtime: false, outbound: true })
  })
})

describe("entity - 派生 schema", () => {
  it("response 按范围过滤并计算投影", () => {
    const UserEntity = defineUser()
    const row = {
      id: 1,
      name: "a",
      expired_at: null,
      passwordHash: "secret",
      status: "pending",
      token: "t",
      suspend_reason: "spam",
      isAdmin: true,
      avatar: "https://a.b/c.png",
    }

    expect(UserEntity.schema.response.parse(row)).toEqual({
      id: 1,
      name: "a",
      expired_at: null,
      status: "pending",
      isAdmin: true,
      avatar: "https://a.b/c.png",
      suspendReason: "spam",
      expired: false,
    })
  })

  it("patch 排除受保护字段, 但保留内部字段", () => {
    const UserEntity = defineUser()

    expect(UserEntity.schema.patch.parse({ name: "b" })).toEqual({ name: "b" })
    expect(UserEntity.schema.patch.parse({ passwordHash: "next" })).toEqual({ passwordHash: "next" })
    expect(UserEntity.schema.patch.parse({ status: "active" })).toEqual({})
  })

  it("create 要求普通必填字段, 接受内部与受保护字段", () => {
    const UserEntity = defineUser()

    expect(() => UserEntity.schema.create.parse({ passwordHash: "x" })).toThrow()
    expect(UserEntity.schema.create.parse({ name: "a", passwordHash: "x", status: "active" })).toMatchObject({
      name: "a",
      status: "active",
    })
  })
})

describe("entity - 校验", () => {
  it("非落库字段必须显式给范围", () => {
    expect(() => entity.define("bad", {
      a: z.string(),
    })).toThrow(/no scope/)
  })

  it("不落库字段不能受保护", () => {
    expect(() => entity.define("bad", {
      a: entity.protect(entity.request(z.string())),
    })).toThrow(/cannot be protected/)
  })

  it("落库字段不能使用非落库范围", () => {
    expect(() => entity.define("bad", {
      a: entity.response(text("a")),
    })).toThrow(/database field/)
  })

  it("投影的源字段必须存在且不是投影", () => {
    expect(() => entity.define("bad", {
      a: entity.from("nope"),
    })).toThrow(/missing field/)
    expect(() =>
      entity.define("bad", {
        a: text("a"),
        b: entity.from("a"),
        c: entity.from("b"),
      }),
    ).toThrow(/another projection/)
  })
})

describe("entity - 类型", () => {
  it("dto 只含出方向字段并并入投影", () => {
    type User = ReturnType<typeof defineUser>
    type Dto = DtoOf<"pg", User["name"], User["fields"]>
    type Row = RowOf<"pg", User["name"], User["fields"]>

    const row = {
      id: 1,
      name: "a",
      expired_at: null,
      passwordHash: "x",
      status: "pending",
      token: "t",
      suspend_reason: "spam",
      isAdmin: true,
      avatar: "https://a.b/c.png",
    } as unknown as Row

    const dto: Dto = {
      id: row.id,
      name: row.name,
      expired_at: row.expired_at,
      status: row.status,
      isAdmin: row.isAdmin,
      avatar: row.avatar,
      suspendReason: row.suspend_reason,
      expired: false,
    }

    // @ts-expect-error internal 字段不属于 DTO
    const withInternal: Dto = { ...dto, passwordHash: "x" }

    expect(Object.keys(withInternal)).toContain("passwordHash")
    expect(dto.suspendReason).toBe("spam")
  })

  it("patch 排除受保护字段", () => {
    type User = ReturnType<typeof defineUser>
    type Patch = PatchOf<"pg", User["name"], User["fields"]>

    const patch: Patch = { name: "b", passwordHash: "x" }

    // @ts-expect-error 受保护字段不可经 update 写入
    const withProtected: Patch = { status: "active" }

    expect(patch.name).toBe("b")
    expect(withProtected).toEqual({ status: "active" })
  })
})

describe("entity - 数据库绑定", () => {
  it("未绑定时操作直接报错", async () => {
    entity.disconnect()
    await expect(defineUser().get(1)).rejects.toThrow(/no database bound/)
  })

  it("绑定后完成一轮增删改查与动作迁移", async () => {
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    const client = new PGlite()
    const db = drizzle(client)

    await client.exec(`
      create table users (
        id serial primary key,
        name text not null,
        expired_at timestamp,
        password_hash text not null,
        status text not null default 'pending',
        token text,
        suspend_reason text
      )
    `)

    entity.connect(db)
    const UserEntity = defineUser()

    const created = await UserEntity.create({ name: "a", passwordHash: "hash" })
    expect(created).toMatchObject({ name: "a", status: "pending" })

    expect(await UserEntity.get(created.id)).toMatchObject({ name: "a" })

    const updated = await UserEntity.update(created.id, { name: "b" })
    expect(updated).toMatchObject({ name: "b" })
    await expect(UserEntity.update(created.id, { status: "active" } as never)).rejects.toThrow(/protected/)

    const activated = await UserEntity.dispatch(created.id, "activate")
    expect(activated).toMatchObject({ status: "active" })
    await expect(UserEntity.dispatch(created.id, "activate")).rejects.toThrow(/expects "pending"/)

    expect(UserEntity.toDto(activated!)).not.toHaveProperty("passwordHash")

    const removed = await UserEntity.remove(created.id)
    expect(removed).toMatchObject({ id: created.id })
    expect(await UserEntity.get(created.id)).toBeNull()

    entity.disconnect()
    await client.close()
  })
})
