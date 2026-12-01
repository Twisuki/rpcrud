import type { Endpoint } from "@/endpoint"
import { PGlite } from "@electric-sql/pglite"
import { integer, serial, text } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { endpoint, entity } from "@/pg"

function defineUser() {
  return entity.define(
    "users",
    {
      id: serial("id").primaryKey(),
      name: text("name").notNull(),
      age: integer("age").notNull().default(0),
      passwordHash: entity.internal(text("password_hash").notNull()),
      status: entity.protect(entity.readOnly(text("status").notNull().default("pending"))),
      password: entity.request(z.string().min(6)),
    },
    {
      activate: entity.transition({ from: "pending", to: "active" }),
      suspend: entity.transition({
        from: "active",
        to: "suspended",
        params: z.object({
          reason: z.string().min(1),
        }),
      }),
    },
    {
      primaryStatus: "status",
      query: {
        filter: {
          name: ["eq", "like"],
          age: ["gte", "lte"],
        },
        sort: ["age", "name"],
        page: { size: 2, maxSize: 10 },
      },
    },
  )
}

async function setup() {
  const client = new PGlite()
  await client.exec(`
    create table users (
      id            serial primary key,
      name          text not null,
      age           integer not null default 0,
      password_hash text not null,
      status        text not null default 'pending'
    )
  `)
  entity.connect(drizzle(client))
  return client
}

describe("endpoint - 入参派生", () => {
  it("按操作给出不同的字段集", async () => {
    const client = await setup()
    const User = defineUser()

    expect((User.input("get") as any).parse(1)).toBe(1)
    expect(Object.keys((User.input("create") as any).shape).sort()).toEqual([
      "age",
      "id",
      "name",
      "password",
    ])
    expect(Object.keys((User.input("update") as any).shape).sort()).toEqual([
      "age",
      "id",
      "name",
      "password",
    ])
    expect((User.input("list") as any).parse({})).toEqual({ page: 1, size: 2 })
    expect((User.input("search") as any).parse({
      filter: {
        age: { gte: 18 },
      },
    })).toMatchObject({
      page: 1,
      size: 2,
      filter: {
        age: { gte: 18 },
      },
    })

    await client.close()
  })

  it("拆分落库值与载荷", async () => {
    const client = await setup()
    const User = defineUser()

    expect(User.splitInput({ id: 1, name: "a", password: "secret" })).toEqual({
      values: { id: 1, name: "a" },
      payload: { password: "secret" },
    })

    await client.close()
  })

  it("dispatch 入参平铺主键与 params", async () => {
    const client = await setup()
    const User = defineUser()

    expect(Object.keys((User.input("dispatch", "suspend") as any).shape).sort()).toEqual(["id", "reason"])

    await client.close()
  })
})

describe("endpoint - 客户端类型", () => {
  it("实体入口带出精确的出参与入参类型", async () => {
    const client = await setup()
    const User = defineUser()
    const userApi = endpoint.group({ namespace: "users" }, {
      get: endpoint.get(User),
      list: endpoint.list(User),
      create: endpoint.create(User),
      remove: endpoint.remove(User),
      activate: endpoint.dispatch(User, "activate"),
      suspend: endpoint.dispatch(User, "suspend"),
    })

    type Got = Awaited<ReturnType<typeof userApi.get>>
    type GetIn = Parameters<typeof userApi.get>[0]
    type SuspendIn = Parameters<typeof userApi.suspend>[0]
    type CreateIn = Parameters<typeof userApi.create>[0]

    const dto: Got = {
      id: 1,
      name: "a",
      age: 0,
      status: "pending",
    }
    const key: GetIn = 1
    const suspend: SuspendIn = { id: 1, reason: "spam" }
    const create: CreateIn = { name: "a", password: "secret" }

    // @ts-expect-error dto 不含 internal 字段
    const withInternal: Got = { ...dto, passwordHash: "x" }

    // @ts-expect-error 主键必须是数字
    const wrongKey: GetIn = "1"

    // @ts-expect-error suspend 需要 reason
    const missingReason: SuspendIn = { id: 1 }

    // @ts-expect-error 创建需要密码载荷
    const noPassword: CreateIn = { name: "a" }

    const page: Awaited<ReturnType<typeof userApi.list>> = {
      items: [dto],
      total: 1,
    }

    expect(userApi.get).toBeTypeOf("function")
    expect([
      dto,
      key,
      suspend,
      create,
      withInternal,
      wrongKey,
      missingReason,
      noPassword,
      page,
    ]).toHaveLength(9)

    await client.close()
  })
})

describe("endpoint - 分组与挂载", () => {
  it("名字由命名空间与键推导, false 表示禁用", () => {
    const userApi = endpoint.group(
      { namespace: "users" },
      {
        get: endpoint.query({
          name: "ignored",
          input: z.object({
            id: z.number(),
          }),
          output: z.string(),
          handler: () => "x",
        }),
        remove: false,
      },
    )

    expect((userApi.get as Endpoint).def.name).toBe("users.get")
    expect(userApi.remove).toBe(false)
  })

  it("挂载期拒绝重名", () => {
    const first = endpoint.query({
      name: "a.b",
      input: z.object({}),
      handler: () => "x",
    })
    const second = endpoint.query({
      name: "a.b",
      input: z.object({}),
      handler: () => "y",
    })

    expect(() => endpoint.mount(first, second)).toThrow(/registered twice/)
  })

  it("挂载期要求名字带命名空间", () => {
    const lonely = endpoint.query({
      name: "lonely",
      input: z.object({}),
      handler: () => "x",
    })

    expect(() => endpoint.mount(lonely)).toThrow(/namespace\.key/)
  })
})

describe("endpoint - 两端中间件", () => {
  it("服务端包信封, 客户端拆信封", async () => {
    const client = await setup()
    const User = defineUser()
    const userApi = endpoint.group({ namespace: "users" }, {
      get: endpoint.get(User),
      create: endpoint.create(User).handle(async ({ input }) => {
        const { values, payload } = User.splitInput(input as Record<string, unknown>)
        const hashed = `hash:${String(payload.password)}`
        return User.toDto(await User.create({ ...values, passwordHash: hashed } as never))
      }),
      list: endpoint.list(User),
      search: endpoint.search(User),
      update: endpoint.update(User),
      remove: endpoint.remove(User),
      activate: endpoint.dispatch(User, "activate"),
      suspend: endpoint.dispatch(User, "suspend"),
    })
    mountAndRoute(userApi)

    endpoint.server.use(async (_ctx, next) => ({ code: 0, data: await next() }))
    endpoint.client.use(async (_request, next) => (await next()).data)

    const created = await userApi.create({ name: "a", age: 30, password: "secret" })
    expect(created).toMatchObject({ name: "a", status: "pending" })

    expect(await userApi.get((created as any).id)).toMatchObject({ name: "a" })
    expect(await userApi.activate({ id: (created as any).id })).toMatchObject({ status: "active" })
    expect(await userApi.suspend({ id: (created as any).id, reason: "spam" })).toMatchObject({ status: "suspended" })

    await client.close()
  })

  it("入参多余键被拒绝", async () => {
    const client = await setup()
    const User = defineUser()
    const userApi = endpoint.group({ namespace: "users" }, {
      get: endpoint.get(User, { by: "name" }),
    })
    mountAndRoute(userApi)

    await expect(endpoint.invoke(userApi.get as Endpoint, {
      input: { name: "a" },
    })).rejects.toThrow(/invalid input/)

    await client.close()
  })

  it("列表与检索走分页", async () => {
    const client = await setup()
    const User = defineUser()
    const userApi = endpoint.group({ namespace: "users" }, {
      list: endpoint.list(User),
      search: endpoint.search(User),
    })
    mountAndRoute(userApi)

    await User.create({ name: "a", age: 10, passwordHash: "h" })
    await User.create({ name: "d", age: 40, passwordHash: "h" })
    await User.create({ name: "b", age: 20, passwordHash: "h" })
    await User.create({ name: "c", age: 30, passwordHash: "h" })

    const page = await userApi.list({
      sort: [
        { by: "age", dir: "asc" },
      ],
    }) as any
    expect(page.items.map((item: any) => item.name)).toEqual(["a", "b"])
    expect(page.total).toBe(4)

    const found = await userApi.search({
      filter: {
        age: { gte: 20 },
      },
      sort: [
        { by: "age", dir: "desc" },
      ],
    }) as any
    expect(found.items.map((item: any) => item.name)).toEqual(["d", "c"])

    await client.close()
  })
})

let routes: Endpoint[] = []

function mountAndRoute(_entries: Record<string, Endpoint<any, any> | false>): void {
  routes = endpoint.mount(_entries)
  endpoint.transport((name, input) => {
    const target = routes.find(item => item.def.name === name)
    if (!target)
      throw new Error(`route "${name}" is not mounted`)
    return endpoint.invoke(target, { input })
  })
}
