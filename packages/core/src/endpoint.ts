import type { z } from "zod"
import type { ActionMap } from "@/core/actions"
import type { DialectKind } from "@/core/mark"
import type {
  CreateInputOf,
  DispatchInputOf,
  DtoOf,
  EntityDefinition,
  Fields,
  ListInput,
  PkValue,
  SearchInput,
  UpdateInputOf,
} from "@/core/types"
import { eq } from "drizzle-orm"
import { z as zod } from "zod"
import { connected } from "@/core/db"

/** 端点错误 */
export class EndpointError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly issues?: unknown[],
  ) {
    super(message)
    this.name = "EndpointError"
  }
}

/** 服务端中间件 */
export type ServerMiddleware = (ctx: any, next: () => Promise<any>) => Promise<any>

/** 客户端中间件 */
export type ClientMiddleware = (
  request: { name: string, input: unknown, headers: Record<string, string> },
  next: () => Promise<any>,
) => Promise<any>

/** 端点种类 */
export type EndpointKind = "query" | "mutation"

/** 端点定义, 类型参数是值而不是 schema */
export interface EndpointDef<TIn = unknown, TOut = unknown> {
  /** 路由名, 形如 `namespace.key` */
  readonly name: string
  /** 端点种类 */
  readonly kind: EndpointKind
  /** 入参 schema */
  readonly input: z.ZodType<TIn>
  /** 出参 schema */
  readonly output: z.ZodType<TOut> | undefined
  /** 服务端处理 */
  readonly handler: (args: { input: TIn, ctx: any }) => Promise<TOut> | TOut
  /** 服务端中间件 */
  readonly middleware: ServerMiddleware[]
  /** 客户端中间件 */
  readonly clientMiddleware: ClientMiddleware[]
}

/** 端点: 可直接调用, 同时携带服务端定义 */
export type Endpoint<TIn = unknown, TOut = unknown>
  = ((input: TIn) => Promise<TOut>) & {
    /** 服务端定义 */
    readonly def: EndpointDef<TIn, TOut>
    /** 追加服务端中间件 */
    use: (middleware: ServerMiddleware) => Endpoint<TIn, TOut>
    /** 追加客户端中间件 */
    useClient: (middleware: ClientMiddleware) => Endpoint<TIn, TOut>
    /** 替换处理函数 */
    handle: (handler: EndpointDef<TIn, TOut>["handler"]) => Endpoint<TIn, TOut>
  }

/** 自定义端点选项 */
export interface EndpointOptions<TIn, TOut> {
  /** 路由名, 形如 `namespace.key` */
  name: string
  /** 入参 schema */
  input: z.ZodType<TIn>
  /** 出参 schema */
  output?: z.ZodType<TOut>
  /** 服务端处理 */
  handler: (args: { input: TIn, ctx: any }) => Promise<TOut> | TOut
  /** 服务端中间件 */
  middleware?: ServerMiddleware[]
  /** 客户端中间件 */
  clientMiddleware?: ClientMiddleware[]
}

/** 分组选项 */
export interface GroupOptions {
  /** 命名空间, 拼在名称前 */
  namespace: string
  /** 组级服务端中间件 */
  middleware?: ServerMiddleware[]
  /** 组级客户端中间件 */
  clientMiddleware?: ClientMiddleware[]
}

const serverMiddleware: ServerMiddleware[] = []
const clientMiddleware: ClientMiddleware[] = []

let transport: ((name: string, input: unknown) => Promise<unknown>) | undefined
let mounted: Endpoint<any, any>[] = []

function createEndpoint<TIn, TOut>(
  def: EndpointDef<TIn, TOut>,
): Endpoint<TIn, TOut> {
  const callable = ((input: TIn) => callRemote(def, input)) as Endpoint<TIn, TOut>
  Object.assign(callable, {
    def,
    use: (middleware: ServerMiddleware) => createEndpoint({
      ...def,
      middleware: [...def.middleware, middleware],
    }),
    useClient: (middleware: ClientMiddleware) => createEndpoint({
      ...def,
      clientMiddleware: [...def.clientMiddleware, middleware],
    }),
    handle: (handler: EndpointDef<TIn, TOut>["handler"]) => createEndpoint({ ...def, handler }),
  })
  return callable
}

async function callRemote<TIn, TOut>(
  def: EndpointDef<TIn, TOut>,
  input: unknown,
): Promise<any> {
  if (!transport)
    throw new EndpointError("no transport configured", "NO_TRANSPORT", 500)

  const layers = [
    ...clientMiddleware,
    ...def.clientMiddleware,
  ]
  const request = { name: def.name, input, headers: {} as Record<string, string> }
  const run = async (index: number): Promise<any> =>
    index === layers.length
      ? transport!(def.name, request.input)
      : layers[index](request, () => run(index + 1))
  return run(0)
}

/** 定义 query 端点 */
export function query<TIn, TOut = unknown>(
  options: EndpointOptions<TIn, TOut>,
): Endpoint<TIn, TOut> {
  return createEndpoint({
    name: options.name,
    kind: "query",
    input: options.input,
    output: options.output,
    handler: options.handler,
    middleware: options.middleware ?? [],
    clientMiddleware: options.clientMiddleware ?? [],
  } as EndpointDef<TIn, TOut>)
}

/** 定义 mutation 端点 */
export function mutation<TIn, TOut = unknown>(
  options: EndpointOptions<TIn, TOut>,
): Endpoint<TIn, TOut> {
  return createEndpoint({
    name: options.name,
    kind: "mutation",
    input: options.input,
    output: options.output,
    handler: options.handler,
    middleware: options.middleware ?? [],
    clientMiddleware: options.clientMiddleware ?? [],
  } as EndpointDef<TIn, TOut>)
}

/** 命名空间与组级中间件 */
export function group<TEntries extends Record<string, Endpoint<any, any> | false>>(
  options: GroupOptions,
  entries: TEntries,
): TEntries {
  const result: Record<string, Endpoint<any, any> | false> = {}
  for (const [key, entry] of Object.entries(entries)) {
    if (entry === false) {
      result[key] = false
      continue
    }
    result[key] = createEndpoint({
      ...entry.def,
      name: `${options.namespace}.${key}`,
      middleware: [
        ...(options.middleware ?? []),
        ...entry.def.middleware,
      ],
      clientMiddleware: [
        ...(options.clientMiddleware ?? []),
        ...entry.def.clientMiddleware,
      ],
    })
  }
  return result as never
}

/** 实体能力: 结构类型, 供实现签名使用 */
interface AnyEntity {
  name: string
  primaryKey: string
  table: any
  fields: any
  fieldMeta: any
  schema: any
  input: any
  splitInput: (input: Record<string, unknown>) => { values: Record<string, unknown>, payload: Record<string, unknown> }
  paginate: (input?: any) => Promise<{ items: any[], total: number }>
  populate: (rows: any[], keys: readonly string[]) => Promise<any[]>
  get: (id: any) => Promise<any>
  query: (options?: any) => Promise<any[]>
  create: (input: any) => Promise<any>
  update: (id: any, patch: any) => Promise<any>
  remove: (id: any) => Promise<any>
  dispatch: (id: any, action: any, params?: any) => Promise<any>
  toDto: (row: any) => any
}

/** 分页结果 */
interface Paged<D> {
  items: D[]
  total: number
}

/** 实体参数 */
type Entity<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>
  = EntityDefinition<TK, TN, TF, TA, TPk>

/** 按主键取一条 */
export function get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
  entity: Entity<TK, TN, TF, TA, TPk>,
): Endpoint<PkValue<TK, TN, TF, TPk>, DtoOf<TK, TN, TF> | null>
/** 按主键取一条并加载关联 */
export function get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[]>(
  entity: Entity<TK, TN, TF, TA, TPk>,
  options: { with: TWith, by?: string },
): Endpoint<PkValue<TK, TN, TF, TPk>, (DtoOf<TK, TN, TF> & Required<Pick<DtoOf<TK, TN, TF>, TWith[number] & keyof DtoOf<TK, TN, TF>>>) | null>
/** 按指定字段取一条 */
export function get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
  entity: Entity<TK, TN, TF, TA, TPk>,
  options: { by: string },
): Endpoint<unknown, DtoOf<TK, TN, TF> | null>
export function get(entity: any, options?: any): any {
  const by = options?.by as string | undefined
  const withKeys = (options?.with ?? []) as string[]
  const input = by
    ? (entity.schema.row as { shape: Record<string, z.ZodType> }).shape[by]
    : entity.input("get")

  return createEndpoint({
    name: `${entity.name}.get`,
    kind: "query",
    input,
    output: zod.union([
      entity.schema.response,
      zod.null(),
    ]),
    handler: async ({ input }) => {
      const key = input as string | number
      const row = by
        ? await entity.query({
            where: eq((entity.table as Record<string, any>)[by], key),
            limit: 1,
          }).then((rows: any[]) => rows[0] ?? null)
        : await entity.get(key)
      if (!row)
        return null
      const [loaded] = withKeys.length > 0
        ? await entity.populate([row], withKeys)
        : [row]
      return entity.toDto(loaded)
    },
    middleware: [],
    clientMiddleware: [],
  })
}

/** 列表 */
export function list<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
  entity: Entity<TK, TN, TF, TA, TPk>,
  options?: { with?: TWith },
): Endpoint<ListInput, Paged<DtoOf<TK, TN, TF> & Required<Pick<DtoOf<TK, TN, TF>, TWith[number] & keyof DtoOf<TK, TN, TF>>>>> {
  const withKeys = (options?.with ?? []) as string[]
  return createEndpoint({
    name: `${entity.name}.list`,
    kind: "query",
    input: entity.input("list"),
    output: zod.object({
      items: zod.array(entity.schema.response),
      total: zod.number(),
    }),
    handler: async ({ input }) => {
      const { items, total } = await (entity as unknown as AnyEntity).paginate(input)
      const loaded = withKeys.length > 0
        ? await (entity as unknown as AnyEntity).populate(items, withKeys)
        : items
      return {
        items: loaded.map((row: any) => entity.toDto(row)),
        total,
      }
    },
    middleware: [],
    clientMiddleware: [],
  }) as unknown as Endpoint<ListInput, Paged<DtoOf<TK, TN, TF> & Required<Pick<DtoOf<TK, TN, TF>, TWith[number] & keyof DtoOf<TK, TN, TF>>>>>
}

/** 检索 */
export function search<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
  entity: Entity<TK, TN, TF, TA, TPk>,
  options?: { with?: TWith },
): Endpoint<SearchInput, Paged<DtoOf<TK, TN, TF> & Required<Pick<DtoOf<TK, TN, TF>, TWith[number] & keyof DtoOf<TK, TN, TF>>>>> {
  const withKeys = (options?.with ?? []) as string[]
  return createEndpoint({
    name: `${entity.name}.search`,
    kind: "query",
    input: entity.input("search"),
    output: zod.object({
      items: zod.array(entity.schema.response),
      total: zod.number(),
    }),
    handler: async ({ input }) => {
      const { items, total } = await (entity as unknown as AnyEntity).paginate(input)
      const loaded = withKeys.length > 0
        ? await (entity as unknown as AnyEntity).populate(items, withKeys)
        : items
      return {
        items: loaded.map((row: any) => entity.toDto(row)),
        total,
      }
    },
    middleware: [],
    clientMiddleware: [],
  }) as unknown as Endpoint<SearchInput, Paged<DtoOf<TK, TN, TF> & Required<Pick<DtoOf<TK, TN, TF>, TWith[number] & keyof DtoOf<TK, TN, TF>>>>>
}

/** 创建 */
export function create<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
  entity: Entity<TK, TN, TF, TA, TPk>,
): Endpoint<CreateInputOf<TK, TN, TF>, DtoOf<TK, TN, TF>> {
  const target = entity as unknown as AnyEntity
  return createEndpoint({
    name: `${target.name}.create`,
    kind: "mutation",
    input: target.input("create"),
    output: target.schema.response,
    handler: async ({ input }) => {
      const { values } = target.splitInput(input as unknown as Record<string, unknown>)
      return target.toDto(await target.create(values))
    },
    middleware: [],
    clientMiddleware: [],
  })
}

/** 更新 */
export function update<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
  entity: Entity<TK, TN, TF, TA, TPk>,
): Endpoint<UpdateInputOf<TK, TN, TF, TPk>, DtoOf<TK, TN, TF> | null> {
  const target = entity as unknown as AnyEntity
  return createEndpoint({
    name: `${target.name}.update`,
    kind: "mutation",
    input: target.input("update"),
    output: zod.union([
      target.schema.response,
      zod.null(),
    ]),
    handler: async ({ input }) => {
      const source = input as unknown as Record<string, unknown>
      const { values } = target.splitInput(source)
      const row = await target.update(source[target.primaryKey], values)
      return row
        ? target.toDto(row)
        : null
    },
    middleware: [],
    clientMiddleware: [],
  })
}

/** 删除 */
export function remove<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
  entity: Entity<TK, TN, TF, TA, TPk>,
): Endpoint<PkValue<TK, TN, TF, TPk>, DtoOf<TK, TN, TF> | null> {
  const target = entity as unknown as AnyEntity
  return createEndpoint({
    name: `${target.name}.remove`,
    kind: "mutation",
    input: target.input("remove"),
    output: zod.union([
      target.schema.response,
      zod.null(),
    ]),
    handler: async ({ input }) => {
      const row = await target.remove(input)
      return row
        ? target.toDto(row)
        : null
    },
    middleware: [],
    clientMiddleware: [],
  })
}

/** 触发动作 */
export function dispatch<
  TK extends DialectKind,
  TN extends string,
  TF extends Fields,
  TA extends ActionMap,
  TPk extends keyof TF & string,
  TAction extends keyof TA & string,
>(
  entity: Entity<TK, TN, TF, TA, TPk>,
  action: TAction,
): Endpoint<DispatchInputOf<TA, TAction, TPk, PkValue<TK, TN, TF, TPk>>, DtoOf<TK, TN, TF> | null> {
  const target = entity as unknown as AnyEntity
  return createEndpoint({
    name: `${target.name}.${action}`,
    kind: "mutation",
    input: target.input("dispatch", action),
    output: zod.union([
      target.schema.response,
      zod.null(),
    ]),
    handler: async ({ input }) => {
      const { [target.primaryKey]: id, ...params } = input as unknown as Record<string, unknown>
      const row = await target.dispatch(id, action, params)
      return row
        ? target.toDto(row)
        : null
    },
    middleware: [],
    clientMiddleware: [],
  })
}

/** 服务端中间件 */
export function useServer(middleware: ServerMiddleware): void {
  serverMiddleware.push(middleware)
}

/** 客户端中间件 */
export function useClient(middleware: ClientMiddleware): void {
  clientMiddleware.push(middleware)
}

/** 配置客户端传输 */
export function setTransport(runner: (name: string, input: unknown) => Promise<unknown>): void {
  transport = runner
}

/** 挂载: 校验并登记 */
export function mount(...entries: Array<Record<string, Endpoint<any, any> | false> | Endpoint<any, any>>): Endpoint<any, any>[] {
  const endpoints: Endpoint<any, any>[] = []
  for (const entry of entries) {
    if (typeof entry === "function")
      endpoints.push(entry)
    else
      endpoints.push(...Object.values(entry).filter((value): value is Endpoint<any, any> => value !== false))
  }

  const names = new Set<string>()
  for (const endpoint of endpoints) {
    if (!endpoint.def.name.includes("."))
      throw new EndpointError(`endpoint name "${endpoint.def.name}" must look like "namespace.key"`, "INVALID_NAME", 500)
    if (names.has(endpoint.def.name))
      throw new EndpointError(`endpoint name "${endpoint.def.name}" is registered twice`, "DUPLICATE_NAME", 500)
    names.add(endpoint.def.name)
  }
  if (endpoints.length > 0 && !connected())
    throw new EndpointError("no database bound: call entity.connect(db) before mounting", "NO_DATABASE", 500)

  mounted = endpoints
  return mounted
}

/** 已挂载的端点 */
export function routes(): Endpoint<any, any>[] {
  return mounted
}

/** 服务端调用: 执行中间件与处理函数, 并校验出入参 */
export async function invoke(endpoint: Endpoint<any, any>, options: { input: unknown, ctx?: any }): Promise<any> {
  const def = endpoint.def
  const layers = [
    ...serverMiddleware,
    ...def.middleware,
  ]
  const ctx = options.ctx ?? {}

  let parsed: unknown
  try {
    parsed = def.input.parse(options.input)
  }
  catch (error) {
    throw new EndpointError(
      `invalid input for "${def.name}": ${(error as Error).message}`,
      "UNPROCESSABLE_CONTENT",
      422,
      (error as { issues?: unknown[] }).issues,
    )
  }

  const produce = async (): Promise<any> => {
    const result = await def.handler({ input: parsed as never, ctx })
    return def.output
      ? def.output.parse(result)
      : result
  }

  const run = async (index: number): Promise<any> =>
    index === layers.length
      ? produce()
      : layers[index](ctx, () => run(index + 1))

  return run(0)
}

/** 端点原语 */
export const endpoint = {
  query,
  mutation,
  group,
  get,
  list,
  search,
  create,
  update,
  remove,
  dispatch,
  mount,
  routes,
  invoke,
  transport: setTransport,
  server: { use: useServer },
  client: { use: useClient },
  Error: EndpointError,
}
