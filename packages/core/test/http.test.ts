import type { Endpoint } from "@/endpoint"
import { PGlite } from "@electric-sql/pglite"
import { serial, text } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"
import { endpoint } from "@/endpoint"
import { createHttpHandler, httpTransport } from "@/http"
import { entity } from "@/pg"

function defineUser() {
  return entity.define("users", {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    passwordHash: entity.internal(text("password_hash").notNull()),
  })
}

async function setup() {
  const client = new PGlite()
  await client.exec(`
    create table users (
      id            serial primary key,
      name          text not null,
      password_hash text not null
    )
  `)
  entity.connect(drizzle(client))
  const User = defineUser()
  const userApi = endpoint.group({ namespace: "users" }, {
    get: endpoint.get(User),
    list: endpoint.list(User),
    create: endpoint.create(User),
  })
  const routes = endpoint.mount(userApi)
  return { client, User, userApi, routes }
}

function asFetch(routes: Endpoint<any, any>[], context?: (request: Request) => unknown) {
  const handler = createHttpHandler({ routes, context })
  return ((input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request
      ? input
      : new Request(String(input), init)
    return handler(request)
  }) as typeof globalThis.fetch
}

afterEach(() => {
  entity.disconnect()
})

describe("http - 协议信封", () => {
  it("成功时包 result.data", async () => {
    const { client, User, routes } = await setup()
    await User.create({ name: "a", passwordHash: "h" })

    const response = await asFetch(routes)("http://local/_e/users.get", {
      method: "POST",
      body: JSON.stringify({ input: 1 }),
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({
      result: {
        data: { id: 1, name: "a" },
      },
    })

    await client.close()
  })

  it("未知路径返回 404 与协议错误", async () => {
    const { client, User: _User, routes } = await setup()

    const response = await asFetch(routes)("http://local/_e/users.nope", {
      method: "POST",
      body: JSON.stringify({ input: 1 }),
    })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body.error.code).toBe(-32601)
    expect(body.error.data).toMatchObject({ code: "NOT_FOUND", httpStatus: 404, path: "users.nope" })

    await client.close()
  })

  it("入参非法返回 422 并带 issues", async () => {
    const { client, User: _User, routes } = await setup()

    const response = await asFetch(routes)("http://local/_e/users.get", {
      method: "POST",
      body: JSON.stringify({ input: "nope" }),
    })
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error.code).toBe(-32600)
    expect(body.error.data.code).toBe("UNPROCESSABLE_CONTENT")
    expect(Array.isArray(body.error.data.issues)).toBe(true)

    await client.close()
  })

  it("坏 body 返回 400", async () => {
    const { client, User: _User, routes } = await setup()

    const response = await asFetch(routes)("http://local/_e/users.get", {
      method: "POST",
      body: "{",
    })
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body.error.code).toBe(-32700)

    await client.close()
  })

  it("批量按索引返回数组, 部分失败用 207", async () => {
    const { client, User, routes } = await setup()
    await User.create({ name: "a", passwordHash: "h" })

    const response = await asFetch(routes)("http://local/_e?batch=1", {
      method: "POST",
      body: JSON.stringify({
        0: { name: "users.get", input: 1 },
        1: { name: "users.get", input: "nope" },
      }),
    })
    const body = await response.json()

    expect(response.status).toBe(207)
    expect(body[0]).toEqual({
      result: {
        data: { id: 1, name: "a" },
      },
    })
    expect(body[1].error.data.httpStatus).toBe(422)

    await client.close()
  })
})

describe("http - 客户端传输", () => {
  it("拆解信封并返回 data", async () => {
    const { client, User, userApi, routes } = await setup()
    await User.create({ name: "a", passwordHash: "h" })

    endpoint.transport(httpTransport({
      url: "http://local",
      fetch: asFetch(routes),
    }))

    expect(await userApi.get(1)).toEqual({ id: 1, name: "a" })

    await client.close()
  })

  it("错误转为 EndpointError", async () => {
    const { client, User: _User, routes } = await setup()
    endpoint.transport(httpTransport({
      url: "http://local",
      fetch: asFetch(routes),
    }))

    await expect(endpoint.invoke(routes[0], { input: 1 })).resolves.toBeNull()
    expect(routes.length).toBeGreaterThan(0)

    const transport = httpTransport({
      url: "http://local",
      fetch: asFetch(routes),
    })
    await expect(transport("users.nope", 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    })

    await client.close()
  })

  it("客户端中间件在协议解包之上运行", async () => {
    const { client, User, userApi, routes } = await setup()
    await User.create({ name: "a", passwordHash: "h" })

    const seen: unknown[] = []
    endpoint.transport(httpTransport({
      url: "http://local",
      fetch: asFetch(routes),
      headers: () => ({ authorization: "Bearer token" }),
    }))
    const traced = userApi.get.useClient(async (_request, next) => {
      const data = await next()
      seen.push(data)
      return data
    })

    await traced(1)

    expect(seen).toEqual([
      { id: 1, name: "a" },
    ])

    await client.close()
  })

  it("服务端中间件拿不到协议信封", async () => {
    const { client, User: _User, routes } = await setup()
    const observed: unknown[] = []

    endpoint.server.use(async (_ctx, next) => {
      const data = await next()
      observed.push(data)
      return data
    })

    const response = await asFetch(routes, () => ({ user: "u" }))("http://local/_e/users.list", {
      method: "POST",
      body: JSON.stringify({ input: {} }),
    })
    const body = await response.json()

    expect(observed).toEqual([
      { items: [], total: 0 },
    ])
    expect(body).toEqual({
      result: {
        data: { items: [], total: 0 },
      },
    })

    await client.close()
  })
})

describe("http - 额外路由外的自定义端点", () => {
  it("自定义 query 也可挂载", async () => {
    const stats = endpoint.query({
      name: "stats.user",
      input: z.object({
        since: z.number().optional(),
      }),
      output: z.object({
        active: z.number(),
      }),
      handler: () => ({ active: 0 }),
    })
    const client = new PGlite()
    entity.connect(drizzle(client))
    await client.exec("create table users (id serial primary key, name text not null, password_hash text not null)")
    const routes = endpoint.mount(stats)

    const response = await asFetch(routes)("http://local/_e/stats.user", {
      method: "POST",
      body: JSON.stringify({ input: {} }),
    })

    expect(await response.json()).toEqual({
      result: {
        data: { active: 0 },
      },
    })

    await client.close()
  })
})
