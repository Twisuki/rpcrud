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
  WithOf,
} from "@/core/types"
import { eq } from "drizzle-orm"
import { z as zod } from "zod"
import { connected } from "@/core/db"
import { EndpointError, ErrorCode } from "@/core/error"

export { EndpointError } from "@/core/error"

/** 服务端中间件 */
export type ServerMiddleware = (ctx: any, next: () => Promise<any>) => Promise<any>

/** 客户端中间件 */
export type ClientMiddleware = (
  request: { name: string, input: unknown, headers: Record<string, string> },
  next: () => Promise<any>,
) => Promise<any>

/** 客户端传输 */
export type Transport = (name: string, input: unknown) => Promise<unknown>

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

/** 应用选项 */
export interface EndpointAppOptions {
  /** 初始服务端中间件 */
  middleware?: ServerMiddleware[]
  /** 初始客户端中间件 */
  clientMiddleware?: ClientMiddleware[]
  /** 初始客户端传输 */
  transport?: Transport
}

/** 应用状态: 一套中间件, 传输与挂载表 */
interface AppState {
  serverMiddleware: ServerMiddleware[]
  clientMiddleware: ClientMiddleware[]
  transport: Transport | undefined
  mounted: Array<Endpoint<any, any>>
}

/** 实体能力: 结构类型, 供实现签名使用 */
interface AnyEntity {
  name: string
  primaryKey: string
  table: any
  fields: any
  fieldMeta: Record<string, { shape: string, flags: { db: boolean, writable: boolean, outbound: boolean } }>
  schema: any
  input: any
  splitInput: (input: Record<string, unknown>) => { values: Record<string, unknown>, payload: Record<string, unknown> }
  paginate: (input?: any) => Promise<{ items: any[], total: number }>
  populate: (rows: readonly any[], keys: readonly any[]) => Promise<any[]>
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

/** 端点所属的应用状态 */
const states = new WeakMap<Endpoint<any, any>, AppState>()

/** 取端点所属的应用状态 */
function stateOf(endpoint: Endpoint<any, any>): AppState {
  const state = states.get(endpoint)
  if (!state)
    throw new EndpointError(`endpoint "${endpoint.def.name}" is not bound to an app`, ErrorCode.invalidEndpoint, 500)
  return state
}

function createEndpoint<TIn, TOut>(
  def: EndpointDef<TIn, TOut>,
  state: AppState,
): Endpoint<TIn, TOut> {
  const callable = ((input: TIn) => callRemote(def, input, state)) as Endpoint<TIn, TOut>
  Object.assign(callable, {
    def,
    use: (middleware: ServerMiddleware) => createEndpoint({
      ...def,
      middleware: [...def.middleware, middleware],
    }, state),
    useClient: (middleware: ClientMiddleware) => createEndpoint({
      ...def,
      clientMiddleware: [...def.clientMiddleware, middleware],
    }, state),
    handle: (handler: EndpointDef<TIn, TOut>["handler"]) => createEndpoint({ ...def, handler }, state),
  })
  states.set(callable, state)
  return callable
}

async function callRemote<TIn, TOut>(
  def: EndpointDef<TIn, TOut>,
  input: unknown,
  state: AppState,
): Promise<any> {
  const send = state.transport
  if (!send)
    throw new EndpointError("no transport configured", ErrorCode.noTransport, 500)

  const layers = [
    ...state.clientMiddleware,
    ...def.clientMiddleware,
  ]
  const request = { name: def.name, input, headers: {} as Record<string, string> }
  const run = async (index: number): Promise<any> =>
    index === layers.length
      ? send(def.name, request.input)
      : layers[index](request, () => run(index + 1))
  return run(0)
}

/** 校验按字段取值的入参, 返回该字段的行 schema */
function assertByField(entity: AnyEntity, by: string): z.ZodType {
  const meta = entity.fieldMeta[by]
  if (!meta)
    throw new EndpointError(`field "${by}" is not a field of "${entity.name}"`, ErrorCode.invalidEndpoint, 500)
  if (!meta.flags.db)
    throw new EndpointError(`field "${by}" of "${entity.name}" is not a database field`, ErrorCode.invalidEndpoint, 500)
  const shape = (entity.schema.row as { shape: Record<string, z.ZodType | undefined> }).shape[by]
  if (!shape)
    throw new EndpointError(`field "${by}" of "${entity.name}" has no row schema`, ErrorCode.invalidEndpoint, 500)
  return shape
}

/** 校验 with 里的关联键 */
function assertRelations(entity: AnyEntity, keys: readonly string[]): readonly string[] {
  for (const key of keys) {
    const meta = entity.fieldMeta[key]
    if (!meta || meta.shape !== "relation")
      throw new EndpointError(`relation "${key}" is not declared on "${entity.name}"`, ErrorCode.invalidEndpoint, 500)
  }
  return keys
}

/** 写入后按需加载关联 */
async function loadRelations(target: AnyEntity, row: any, keys: readonly string[]): Promise<any[]> {
  if (!row || keys.length === 0)
    return [row]
  return target.populate([row], keys)
}

/** 定义 query 端点 */
function createQuery<TIn, TOut = unknown>(
  options: EndpointOptions<TIn, TOut>,
  state: AppState,
): Endpoint<TIn, TOut> {
  return createEndpoint({
    name: options.name,
    kind: "query",
    input: options.input,
    output: options.output,
    handler: options.handler,
    middleware: options.middleware ?? [],
    clientMiddleware: options.clientMiddleware ?? [],
  } as EndpointDef<TIn, TOut>, state)
}

/** 定义 mutation 端点 */
function createMutation<TIn, TOut = unknown>(
  options: EndpointOptions<TIn, TOut>,
  state: AppState,
): Endpoint<TIn, TOut> {
  return createEndpoint({
    name: options.name,
    kind: "mutation",
    input: options.input,
    output: options.output,
    handler: options.handler,
    middleware: options.middleware ?? [],
    clientMiddleware: options.clientMiddleware ?? [],
  } as EndpointDef<TIn, TOut>, state)
}

/** 服务端调用: 执行中间件与处理函数, 并校验出入参 */
export async function invoke(endpoint: Endpoint<any, any>, options: { input: unknown, ctx?: any }): Promise<any> {
  const def = endpoint.def
  const layers = [
    ...stateOf(endpoint).serverMiddleware,
    ...def.middleware,
  ]
  const ctx = options.ctx ?? {}

  const parsed = def.input.safeParse(options.input)
  if (!parsed.success) {
    throw new EndpointError(
      `invalid input for "${def.name}": ${parsed.error.message}`,
      ErrorCode.invalidInput,
      422,
      parsed.error.issues,
    )
  }

  const produce = async (): Promise<any> => {
    const result = await def.handler({ input: parsed.data as never, ctx })
    if (!def.output)
      return result
    const output = def.output.safeParse(result)
    if (!output.success) {
      throw new EndpointError(
        `invalid output for "${def.name}": ${output.error.message}`,
        ErrorCode.invalidOutput,
        500,
        output.error.issues,
      )
    }
    return output.data
  }

  const run = async (index: number): Promise<any> =>
    index === layers.length
      ? produce()
      : layers[index](ctx, () => run(index + 1))

  return run(0)
}

/** 端点应用: 一套服务端与客户端中间件, 传输与挂载表 */
export class EndpointApp {
  private readonly state: AppState

  /** 错误类 */
  readonly Error = EndpointError

  /** 全局服务端中间件 */
  readonly server: { use: (middleware: ServerMiddleware) => void }

  /** 全局客户端中间件 */
  readonly client: { use: (middleware: ClientMiddleware) => void }

  constructor(options: EndpointAppOptions = {}) {
    this.state = {
      serverMiddleware: [
        ...(options.middleware ?? []),
      ],
      clientMiddleware: [
        ...(options.clientMiddleware ?? []),
      ],
      transport: options.transport,
      mounted: [],
    }
    this.server = {
      use: (middleware: ServerMiddleware): void => {
        this.state.serverMiddleware.push(middleware)
      },
    }
    this.client = {
      use: (middleware: ClientMiddleware): void => {
        this.state.clientMiddleware.push(middleware)
      },
    }
  }

  /** 定义 query 端点 */
  query<TIn, TOut = unknown>(options: EndpointOptions<TIn, TOut>): Endpoint<TIn, TOut> {
    return createQuery(options, this.state)
  }

  /** 定义 mutation 端点 */
  mutation<TIn, TOut = unknown>(options: EndpointOptions<TIn, TOut>): Endpoint<TIn, TOut> {
    return createMutation(options, this.state)
  }

  /** 命名空间与组级中间件 */
  group<TEntries extends Record<string, Endpoint<any, any> | false>>(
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
      }, this.state)
    }
    return result as never
  }

  /** 按主键取一条 */
  get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
    entity: Entity<TK, TN, TF, TA, TPk>,
  ): Endpoint<PkValue<TK, TN, TF, TPk>, DtoOf<TK, TN, TF> | null>
  /** 按主键取一条并加载关联 */
  get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[]>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options: { with: TWith, by?: string },
  ): Endpoint<PkValue<TK, TN, TF, TPk>, WithOf<DtoOf<TK, TN, TF>, TWith> | null>
  /** 按指定字段取一条 */
  get<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options: { by: string },
  ): Endpoint<unknown, DtoOf<TK, TN, TF> | null>
  get(entity: any, options?: any): any {
    const target = entity as AnyEntity
    const by = options?.by as string | undefined
    const withKeys = assertRelations(target, (options?.with ?? []) as string[])
    const input = by
      ? assertByField(target, by)
      : target.input("get")

    return createEndpoint({
      name: `${target.name}.get`,
      kind: "query",
      input,
      output: zod.union([
        target.schema.response,
        zod.null(),
      ]),
      handler: async ({ input }) => {
        const key = input as string | number
        const row = by
          ? await target.query({
              where: eq(target.table[by], key),
              limit: 1,
            }).then((rows: any[]) => rows[0] ?? null)
          : await target.get(key)
        if (!row)
          return null
        const [loaded] = await loadRelations(target, row, withKeys)
        return target.toDto(loaded)
      },
      middleware: [],
      clientMiddleware: [],
    }, this.state)
  }

  /** 列表 */
  list<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options?: { with?: TWith },
  ): Endpoint<ListInput, Paged<WithOf<DtoOf<TK, TN, TF>, TWith>>> {
    const target = entity as AnyEntity
    return this.page(target, "list", target.input("list"), assertRelations(target, options?.with ?? [])) as never
  }

  /** 检索 */
  search<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options?: { with?: TWith },
  ): Endpoint<SearchInput, Paged<WithOf<DtoOf<TK, TN, TF>, TWith>>> {
    const target = entity as AnyEntity
    return this.page(target, "search", target.input("search"), assertRelations(target, options?.with ?? [])) as never
  }

  /** 创建 */
  create<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options?: { with?: TWith },
  ): Endpoint<CreateInputOf<TK, TN, TF>, WithOf<DtoOf<TK, TN, TF>, TWith>> {
    const target = entity as AnyEntity
    const withKeys = assertRelations(target, options?.with ?? [])
    return createEndpoint({
      name: `${target.name}.create`,
      kind: "mutation",
      input: target.input("create"),
      output: target.schema.response,
      handler: async ({ input }) => {
        const { values } = target.splitInput(input as unknown as Record<string, unknown>)
        const [loaded] = await loadRelations(target, await target.create(values), withKeys)
        return target.toDto(loaded)
      },
      middleware: [],
      clientMiddleware: [],
    }, this.state) as never
  }

  /** 更新 */
  update<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string, TWith extends readonly string[] = []>(
    entity: Entity<TK, TN, TF, TA, TPk>,
    options?: { with?: TWith },
  ): Endpoint<UpdateInputOf<TK, TN, TF, TPk>, WithOf<DtoOf<TK, TN, TF>, TWith> | null> {
    const target = entity as AnyEntity
    const withKeys = assertRelations(target, options?.with ?? [])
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
        if (!row)
          return null
        const [loaded] = await loadRelations(target, row, withKeys)
        return target.toDto(loaded)
      },
      middleware: [],
      clientMiddleware: [],
    }, this.state) as never
  }

  /** 删除 */
  remove<TK extends DialectKind, TN extends string, TF extends Fields, TA extends ActionMap, TPk extends keyof TF & string>(
    entity: Entity<TK, TN, TF, TA, TPk>,
  ): Endpoint<PkValue<TK, TN, TF, TPk>, DtoOf<TK, TN, TF> | null> {
    const target = entity as AnyEntity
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
    }, this.state)
  }

  /** 触发动作 */
  dispatch<
    TK extends DialectKind,
    TN extends string,
    TF extends Fields,
    TA extends ActionMap,
    TPk extends keyof TF & string,
    TAction extends keyof TA & string,
    TWith extends readonly string[] = [],
  >(
    entity: Entity<TK, TN, TF, TA, TPk>,
    action: TAction,
    options?: { with?: TWith },
  ): Endpoint<DispatchInputOf<TA, TAction, TPk, PkValue<TK, TN, TF, TPk>>, WithOf<DtoOf<TK, TN, TF>, TWith> | null> {
    const target = entity as AnyEntity
    const withKeys = assertRelations(target, options?.with ?? [])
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
        if (!row)
          return null
        const [loaded] = await loadRelations(target, row, withKeys)
        return target.toDto(loaded)
      },
      middleware: [],
      clientMiddleware: [],
    }, this.state) as never
  }

  /** 挂载: 校验并登记 */
  mount(...items: Array<Record<string, Endpoint<any, any> | false> | Endpoint<any, any>>): Endpoint<any, any>[] {
    const endpoints: Endpoint<any, any>[] = []
    for (const entry of items) {
      if (typeof entry === "function")
        endpoints.push(entry)
      else
        endpoints.push(...Object.values(entry).filter((value): value is Endpoint<any, any> => value !== false))
    }
    if (endpoints.length === 0)
      return this.state.mounted

    for (const endpoint of endpoints) {
      if (states.get(endpoint) !== this.state)
        throw new EndpointError(`endpoint "${endpoint.def.name}" was created by another app`, ErrorCode.invalidEndpoint, 500)
    }

    const names = new Set<string>()
    for (const endpoint of endpoints) {
      if (!endpoint.def.name.includes("."))
        throw new EndpointError(`endpoint name "${endpoint.def.name}" must look like "namespace.key"`, ErrorCode.invalidName, 500)
      if (names.has(endpoint.def.name))
        throw new EndpointError(`endpoint name "${endpoint.def.name}" is registered twice`, ErrorCode.duplicateName, 500)
      names.add(endpoint.def.name)
    }
    if (!connected())
      throw new EndpointError("no database bound: call entity.connect(db) before mounting", ErrorCode.noDatabase, 500)

    this.state.mounted = endpoints
    return this.state.mounted
  }

  /** 已挂载的端点 */
  routes(): Endpoint<any, any>[] {
    return this.state.mounted
  }

  /** 服务端调用: 执行中间件与处理函数, 并校验出入参 */
  invoke(endpoint: Endpoint<any, any>, options: { input: unknown, ctx?: any }): Promise<any> {
    return invoke(endpoint, options)
  }

  /** 配置客户端传输 */
  transport(runner: Transport): void {
    this.state.transport = runner
  }

  /** 分页查询, 出参为 DTO */
  private page(entity: AnyEntity, action: string, input: z.ZodType, withKeys: readonly string[]): Endpoint<any, any> {
    return createEndpoint({
      name: `${entity.name}.${action}`,
      kind: "query",
      input,
      output: zod.object({
        items: zod.array(entity.schema.response),
        total: zod.number(),
      }),
      handler: async ({ input }) => {
        const { items, total } = await entity.paginate(input)
        const loaded = withKeys.length > 0
          ? await entity.populate(items, withKeys)
          : items
        return {
          items: loaded.map((row: any) => entity.toDto(row)),
          total,
        }
      },
      middleware: [],
      clientMiddleware: [],
    }, this.state)
  }
}

/** 创建端点应用 */
export function createEndpointApp(options: EndpointAppOptions = {}): EndpointApp {
  return new EndpointApp(options)
}

/** 默认应用: 顶层 API 绑定的实例 */
export const endpoint = createEndpointApp()
