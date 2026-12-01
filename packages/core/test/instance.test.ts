import { PGlite } from "@electric-sql/pglite"
import { serial, text } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import { entity } from "@/pg"

function defineUser() {
  return entity.define(
    "users",
    {
      id: serial("id").primaryKey(),
      name: text("name").notNull(),
      passwordHash: entity.internal(text("password_hash").notNull()),
      status: entity.protect(entity.readOnly(text("status").notNull().default("pending"))),
      suspendReason: entity.from(z.string(), (row: Record<string, any>) => `${row.name}:${row.status}`),
    },
    {
      activate: entity.transition({ from: "pending", to: "active" }),
    },
    { primaryStatus: "status" },
  )
}

async function setup() {
  const client = new PGlite()
  await client.exec(`
    create table users (
      id            serial primary key,
      name          text not null,
      password_hash text not null,
      status        text not null default 'pending'
    )
  `)
  entity.connect(drizzle(client))
  return {
    client,
    User: defineUser(),
  }
}

afterEach(() => {
  entity.disconnect()
  vi.restoreAllMocks()
})

describe("instance - 快照", () => {
  it("读字段与投影, toJSON 含 internal, toResponse 不含", async () => {
    const { client, User } = await setup()
    await User.create({ name: "a", passwordHash: "hash" })

    const user = await User.get(1)
    expect(user).not.toBeNull()
    expect(user!.name).toBe("a")
    expect(user!.suspendReason).toBe("a:pending")
    expect(user!.toJSON()).toMatchObject({
      id: 1,
      name: "a",
      passwordHash: "hash",
      status: "pending",
    })
    expect(user!.toResponse()).not.toHaveProperty("passwordHash")

    await client.close()
  })

  it("update 返回新实例, 原实例不变", async () => {
    const { client, User } = await setup()
    const created = await User.create({ name: "a", passwordHash: "hash" })

    const next = await created.update({ name: "b" })

    expect(created.name).toBe("a")
    expect(next!.name).toBe("b")
    expect((await User.get(1))!.name).toBe("b")

    await client.close()
  })

  it("dispatch 返回新实例并推进状态", async () => {
    const { client, User } = await setup()
    const created = await User.create({ name: "a", passwordHash: "hash" })

    const activated = await created.dispatch("activate")

    expect(created.status).toBe("pending")
    expect(activated!.status).toBe("active")
    expect(activated!.suspendReason).toBe("a:active")

    await client.close()
  })

  it("set 只改快照, 受保护字段给出提示", async () => {
    const { client, User } = await setup()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const created = await User.create({ name: "a", passwordHash: "hash" })

    const renamed = created.set("name", "b")
    expect(renamed.name).toBe("b")
    expect(renamed.id).toBe(created.id)
    expect((await User.get(1))!.name).toBe("a")
    expect(warn).not.toHaveBeenCalled()

    const forced = created.set("status", "active")
    expect(forced.status).toBe("active")
    expect(warn).toHaveBeenCalledOnce()
    expect((await User.get(1))!.status).toBe("pending")

    await client.close()
  })

  it("remove 删除自身", async () => {
    const { client, User } = await setup()
    const created = await User.create({ name: "a", passwordHash: "hash" })

    await created.remove()

    expect(await User.get(1)).toBeNull()

    await client.close()
  })
})
