# @rpcrud/core

Entity and Endpoint primitives for rpcrud.

## Entry points

- `@rpcrud/core/pg` - PostgreSQL
- `@rpcrud/core/mysql` - MySQL
- `@rpcrud/core/sqlite` - SQLite

Each entry pulls only its own table builder, so no unused dialect code ends up in a bundle. The three dialects share the same field model; the only behavioural difference is write returning.

| dialect     | write returning                                              |
| ----------- | ------------------------------------------------------------ |
| pg / sqlite | 支持 `.returning()`, 写入后直接拿到行                        |
| mysql       | 不支持, 写入后按主键回查; 主键非自增时需在 insert 时显式给出 |

## Entity

```ts
import { entity } from "@rpcrud/core/pg"
import { serial, text, timestamp } from "drizzle-orm/pg-core"
import { z } from "zod"

export const UserEntity = entity.define("users", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  expired_at: timestamp("expired_at"),

  passwordHash: entity.internal(text("password_hash").notNull()),
  status: entity.protect(entity.readOnly(text("status").notNull().default("pending"))),

  password: entity.request(z.string().min(8)),
  isAdmin: entity.response(z.boolean()),

  suspend_reason: entity.internal(text("suspend_reason")),
  suspendReason: entity.from("suspend_reason"),
  expired: entity.from(z.boolean(), row => row.expired_at !== null && row.expired_at <= new Date()),
})
```

A field is described by three independent axes.

### Source

| form                      | value                  | type         |
| ------------------------- | ---------------------- | ------------ |
| bare field                | the database field     | Drizzle      |
| zod schema                | carried by the payload | that schema  |
| `entity.from("name")`     | identity projection    | source field |
| `entity.from(schema, fn)` | calc projection        | that schema  |

### Scope

| marker               | db  | runtime | inbound | outbound |
| -------------------- | --- | ------- | ------- | -------- |
| bare field           | y   | y       | y       | y        |
| `entity.writeOnly()` | y   | y       | y       | n        |
| `entity.readOnly()`  | y   | y       | n       | y        |
| `entity.internal()`  | y   | y       | n       | n        |
| `entity.request()`   | n   | y       | y       | n        |
| `entity.response()`  | n   | y       | n       | y        |
| `entity.dto()`       | n   | y       | y       | y        |

Non-database fields carry their own zod schema and need an explicit scope. Projections default to `response`.

### Mutability

`entity.protect()` removes a field from the update payload, so it can only be written by a `dispatch` action. `entity.protect(entity.readOnly(f))` is the state field: visible to clients, writable only by the state machine.

## Schemas

| schema            | operation       | fields                                            |
| ----------------- | --------------- | ------------------------------------------------- |
| `schema.row`      | `get` / `query` | database row                                      |
| `schema.create`   | `create`        | database fields, required per notNull and default |
| `schema.patch`    | `update`        | writable database fields, all optional            |
| `schema.response` | serialization   | outbound fields plus projections                  |

## Database binding

```ts
import { entity } from "@rpcrud/core/pg"
import { drizzle } from "drizzle-orm/node-postgres"

entity.connect(drizzle(pool))

const user = await UserEntity.create({ name: "a", passwordHash: "hash" })
await UserEntity.get(user.id)
await UserEntity.update(user.id, { name: "b" })
await UserEntity.dispatch(user.id, "activate")
await UserEntity.remove(user.id)
UserEntity.toDto(user)
```

- `update` 拒绝受保护字段, 它们是 action 的唯一写库路径
- `toDto` 按 `schema.response` 序列化
- 未绑定时调用以上操作直接抛错

Operations return immutable snapshots:

```ts
const user = await UserEntity.get(1)
user!.name // row value
user!.toJSON() // every runtime field, internal included
user!.toResponse() // DTO, internal excluded
await user!.update({ name: "b" }) // new snapshot, the old one is untouched
await user!.dispatch("activate")
await user!.remove()
user!.set("name", "c") // snapshot only, protected fields just warn
```

Projections are exposed as getters, so `user.suspendReason` works without touching the response schema.

Any drizzle driver works: `entity.connect(db)` accepts a pg, mysql or sqlite handle.

## Endpoint

```ts
import { endpoint, entity } from "@rpcrud/core/pg"

const userApi = endpoint.group(
  {
    namespace: "users",
    middleware: [auth]
  },
  {
    get: endpoint.get(UserEntity),
    list: endpoint.list(UserEntity),
    search: endpoint.search(UserEntity),
    create: endpoint.create(UserEntity),
    update: endpoint.update(UserEntity),
    remove: endpoint.remove(UserEntity),
    activate: endpoint.dispatch(UserEntity, "activate"),
  },
)

endpoint.server.use(async (ctx, next) => ({ code: 0, data: await next() }))
endpoint.client.use(async (_request, next) => (await next()).data)
endpoint.mount(userApi)
endpoint.transport((name, input) => post(`/_e/${name}`, input))

const user = await userApi.get(1)
```

- `query` / `mutation` 是原语, 实体入口只是语法糖
- `list` / `search` 的入参来自实体的 `options.query`
- 入参 strict 校验, 出参在中间件之内校验, 信封由服务端中间件加, 客户端中间件拆
- 读操作与 `create` / `update` / `dispatch` 都接受 `{ with }`, 命中的关联在出参类型上收窄为必填

### App

`endpoint` 是默认实例, 每个实例持有自己的中间件, 传输与挂载表. 需要隔离两套端点时用工厂:

```ts
import { createEndpointApp } from "@rpcrud/core/pg"

const app = createEndpointApp({
  middleware: [auth]
})
const adminApi = app.group({ namespace: "admin.users" }, {
  get: app.get(UserEntity),
})
app.mount(adminApi)
```

- 端点携带创建它的 app, 因此 `invoke` 与客户端调用都走同一个 app 的中间件与传输
- `mount` 拒绝混入其它 app 的端点
- 数据库绑定仍然是全局的: 一个进程一套 `entity.connect(db)`

### Errors

所有失败都是 `endpoint.Error` (`EndpointError`), 带 `code`, `status`, 可选 `issues`. 实体层与端点层共用同一套码:

| 场景                          | code                    | status          |
| ----------------------------- | ----------------------- | --------------- |
| 入参校验失败                  | `UNPROCESSABLE_CONTENT` | 422             |
| 写受保护字段                  | `PROTECTED_FIELD`       | 409             |
| 动作前置状态不符 / guard 拒绝 | `CONFLICT`              | 409             |
| 未绑定数据库                  | `NO_DATABASE`           | 500             |
| 出参校验失败                  | `INVALID_OUTPUT`        | 500             |
| 定义或挂载配置错误            | `INVALID_ENDPOINT` 等   | 500             |
| 其余未知异常                  | `INTERNAL_SERVER_ERROR` | 500, 不泄露细节 |

## HTTP transport

```ts
import { createHttpHandler, httpTransport } from "@rpcrud/core/http"
import { endpoint } from "@rpcrud/core/pg"

const routes = endpoint.mount(userApi)

const handle = createHttpHandler({
  routes,
  context: request => ({ headers: request.headers }),
})

endpoint.transport(httpTransport({ url: "https://api.example.com" }))
const user = await userApi.get(1)
```

Wire format, aligned with tRPC:

```json
{ "result": { "data": { "id": 1 } } }
```

```json
{
  "error": {
    "message": "...",
    "code": -32600,
    "data": { "code": "UNPROCESSABLE_CONTENT", "httpStatus": 422, "path": "users.get", "issues": [] }
  }
}
```

- 协议信封由传输层独占, 中间件与 handler 只看到 `data`
- 批量: `POST /_e?batch=1`, body 为索引键对象, 部分失败返回 207
- `createHttpHandler` 返回 `(Request) => Response`, 可直接跑在 Bun, Deno, Node 22, Hono 与 Next

## Relations

```ts
const NoteEntity = entity.define("notes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),

  author: entity.belongsTo(() => UserEntity, { foreignKey: "userId" }),
  comments: entity.hasMany(() => CommentEntity, { foreignKey: "noteId", orderBy: "createdAt", limit: 20 }),
})

const notes = await NoteEntity.populate(await NoteEntity.query(), ["author"])
notes[0].author // UserDto | undefined

const detail = endpoint.get(NoteEntity, {
  with: ["author"]
})
const one = await detail(1)
one!.author // UserDto, narrowed to required
```

- 关联不落库, 响应里是可选属性, 未加载时为 `undefined`
- `populate` 每个关联一次 `in` 查询, 与行数无关
- 不做隐式懒加载, 不做嵌套加载, 不做按关联过滤
- 外键约束交给 drizzle 的 `.references()`, 框架原样透传
