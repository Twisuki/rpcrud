import { PGlite } from "@electric-sql/pglite"
import { integer, serial, text } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"
import { endpoint, entity } from "@/pg"

function defineEntities() {
  const User = entity.define("users", {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
  })

  const Note = entity.define("notes", {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    userId: integer("user_id").notNull(),

    author: entity.belongsTo(() => User, { foreignKey: "userId" }),
    authorName: entity.from(z.string(), (row: Record<string, any>) => `#${row.id} ${row.title}`),
  })

  const Comment = entity.define("comments", {
    id: serial("id").primaryKey(),
    noteId: integer("note_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),

    note: entity.hasMany(() => Note, { foreignKey: "userId" }),
  })

  const Thread = entity.define("threads", {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    comments: entity.hasMany(() => Comment, { foreignKey: "noteId", orderBy: "createdAt", limit: 2 }),
  })

  return { User, Note, Comment, Thread }
}

async function setup() {
  const client = new PGlite()
  await client.exec(`
    create table users (id serial primary key, name text not null);
    create table notes (id serial primary key, title text not null, user_id integer not null);
    create table comments (id serial primary key, note_id integer not null, body text not null, created_at integer not null);
    create table threads (id serial primary key, title text not null);
  `)
  entity.connect(drizzle(client))
  return {
    client,
    ...defineEntities(),
  }
}

afterEach(() => {
  entity.disconnect()
})

describe("relations - 声明与校验", () => {
  it("关联不入表, 且响应里是可选属性", async () => {
    const { client, Note } = await setup()

    expect(Object.keys(Note.table)).not.toContain("author")
    expect(Note.fieldMeta.author).toMatchObject({ shape: "relation", scope: "response" })
    expect(Note.fieldMeta.author.flags).toMatchObject({
      db: false,
      runtime: true,
      inbound: false,
      outbound: true,
      writable: false,
    })

    await client.close()
  })

  it("外键缺失或不是落库字段时报错", async () => {
    const { client } = await setup()

    expect(() =>
      entity.define("bad_notes", {
        id: serial("id").primaryKey(),
        author: entity.belongsTo(() => ({}) as never, { foreignKey: "nope" }),
      }),
    ).toThrow(/missing field/)

    await client.close()
  })

  it("关联不能叠加范围标记", async () => {
    const { client } = await setup()

    expect(() =>
      entity.define("bad_notes", {
        id: serial("id").primaryKey(),
        userId: integer("user_id").notNull(),
        author: entity.readOnly(entity.belongsTo(() => ({}) as never, { foreignKey: "userId" })),
      }),
    ).toThrow(/cannot carry a scope/)

    await client.close()
  })
})

describe("relations - 加载", () => {
  it("belongsTo 用一次 in 查询回填", async () => {
    const { client, User, Note } = await setup()
    await User.create({ name: "u1" })
    await User.create({ name: "u2" })
    await Note.create({ title: "n1", userId: 1 })
    await Note.create({ title: "n2", userId: 2 })
    await Note.create({ title: "n3", userId: 1 })

    const notes = await Note.query()
    expect(notes[0].author).toBeUndefined()

    const loaded = await Note.populate(notes, ["author"])

    expect(loaded.map(note => note.author?.name)).toEqual(["u1", "u2", "u1"])
    expect(notes[0].author).toBeUndefined()

    await client.close()
  })

  it("hasMany 分组并按 orderBy 与 limit 处理", async () => {
    const { client, Comment, Thread } = await setup()
    await Comment.create({ noteId: 1, body: "c1", createdAt: 3 })
    await Comment.create({ noteId: 1, body: "c2", createdAt: 1 })
    await Comment.create({ noteId: 1, body: "c3", createdAt: 2 })
    await Comment.create({ noteId: 2, body: "c4", createdAt: 1 })
    await Thread.create({ title: "t1" })
    await Thread.create({ title: "t2" })

    const threads = await Thread.query()
    const loaded = await Thread.populate(threads, ["comments"])

    expect(loaded[0].comments?.map(item => item.body)).toEqual(["c2", "c3"])
    expect(loaded[1].comments?.map(item => item.body)).toEqual(["c4"])

    await client.close()
  })

  it("未声明的关联加载时报错", async () => {
    const { client, Note } = await setup()

    await expect(Note.populate([], ["nope" as never])).rejects.toThrow(/not declared/)

    await client.close()
  })
})

describe("relations - 端点", () => {
  it("with 让关联出现在 DTO 里", async () => {
    const { client, User, Note } = await setup()
    await User.create({ name: "u1" })
    await Note.create({ title: "n1", userId: 1 })

    const plain = endpoint.group({ namespace: "notes" }, {
      get: endpoint.get(Note),
    })
    const withAuthor = endpoint.group({ namespace: "notesFull" }, {
      get: endpoint.get(Note, {
        with: ["author"],
      }),
    })

    const routes = endpoint.mount(plain, withAuthor)
    endpoint.transport((name, input) => {
      const target = routes.find(item => item.def.name === name)
      if (!target)
        throw new Error(`route "${name}" is not mounted`)
      return endpoint.invoke(target, { input })
    })

    type Plain = Awaited<ReturnType<typeof plain.get>>
    type WithAuthor = Awaited<ReturnType<typeof withAuthor.get>>

    const plainNote: Plain = {
      id: 1,
      title: "n1",
      userId: 1,
      authorName: "#1 n1",
    }
    const withNote: WithAuthor = {
      ...plainNote,
      author: { id: 1, name: "u1" },
    }

    // @ts-expect-error 未声明 with 时 author 可选, 但这里不写也能通过, 用错误类型验证收窄
    const wrong: WithAuthor = { ...plainNote, author: 1 }

    expect(withNote.author.name).toBe("u1")
    expect(wrong).toBeDefined()
    expect(plainNote.author).toBeUndefined()

    await client.close()
  })

  it("list 也能带关联", async () => {
    const { client, User, Note } = await setup()
    await User.create({ name: "u1" })
    await Note.create({ title: "n1", userId: 1 })

    const noteApi = endpoint.group({ namespace: "notes" }, {
      list: endpoint.list(Note, {
        with: ["author"],
      }),
    })
    const routes = endpoint.mount(noteApi)
    const response = await endpoint.invoke(routes[0], { input: {} })

    expect(response.items[0].author).toEqual({ id: 1, name: "u1" })

    await client.close()
  })
})
