import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { integer, text } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"
import { entity } from "@/sqlite"

function defineNote() {
  return entity.define(
    "notes",
    {
      id: integer("id").primaryKey({ autoIncrement: true }),
      title: text("title").notNull(),
      secret: entity.internal(text("secret").notNull()),
      status: entity.protect(entity.readOnly(text("status").notNull().default("draft"))),
      createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
      summary: entity.from(z.string(), (row: Record<string, any>) => `#${row.id} ${row.title}`),
    },
    {
      publish: entity.transition({ from: "draft", to: "published" }),
    },
    { primaryStatus: "status" },
  )
}

afterEach(() => {
  entity.disconnect()
})

describe("sqlite", () => {
  it("建表与端到端增删改查", async () => {
    const client = new Database(":memory:")
    client.exec(`
      create table notes (
        id         integer primary key autoincrement,
        title      text not null,
        secret     text not null,
        status     text not null default 'draft',
        created_at integer not null
      )
    `)

    entity.connect(drizzle(client))
    const Note = defineNote()
    const createdAt = new Date(1000)

    const created = await Note.create({ title: "a", secret: "s", createdAt })
    expect(created).toMatchObject({ id: 1, title: "a", status: "draft" })

    expect(await Note.get(created.id)).toMatchObject({ title: "a" })
    expect(await Note.update(created.id, { title: "b" })).toMatchObject({ title: "b" })
    await expect(Note.update(created.id, { status: "published" } as never)).rejects.toThrow(/protected/)

    const published = await Note.dispatch(created.id, "publish")
    expect(published).toMatchObject({ status: "published" })

    expect(Note.toDto(published!)).toEqual({
      id: 1,
      title: "b",
      status: "published",
      createdAt,
      summary: "#1 b",
    })

    expect(await Note.remove(created.id)).toMatchObject({ id: 1 })
    expect(await Note.get(created.id)).toBeNull()

    client.close()
  })

  it("未绑定时操作报错", async () => {
    await expect(defineNote().get(1)).rejects.toThrow(/no database bound/)
  })
})
