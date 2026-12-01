import type { Envelope } from "@/core/protocol"
import type { Endpoint } from "@/endpoint"
import { failure, parseFailure, statusOf, success, unwrap } from "@/core/protocol"
import { EndpointError, invoke } from "@/endpoint"

/** HTTP 入口选项 */
export interface HttpHandlerOptions {
  /** 已挂载的端点 */
  routes: Endpoint<any, any>[]
  /** 路径前缀 */
  prefix?: string
  /** 由请求构造 ctx */
  context?: (request: Request) => unknown | Promise<unknown>
}

/** 客户端传输选项 */
export interface HttpTransportOptions {
  /** 服务地址, 例如 https://api.example.com */
  url: string
  /** 路径前缀 */
  prefix?: string
  /** 额外请求头 */
  headers?: Record<string, string> | (() => Record<string, string>)
  /** 自定义 fetch */
  fetch?: typeof globalThis.fetch
}

interface Call {
  name: string
  input: unknown
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

async function runOne(
  routes: Map<string, Endpoint<any, any>>,
  call: Call,
  ctx: unknown,
): Promise<{ status: number, body: Envelope }> {
  const target = routes.get(call.name)
  if (!target) {
    const error = new EndpointError(`endpoint "${call.name}" is not mounted`, "NOT_FOUND", 404)
    return {
      status: 404,
      body: failure(error, call.name),
    }
  }
  try {
    return {
      status: 200,
      body: success(await invoke(target, { input: call.input, ctx })),
    }
  }
  catch (error) {
    return {
      status: statusOf(error),
      body: failure(error, call.name),
    }
  }
}

/** 创建 fetch 标准入口 */
export function createHttpHandler(options: HttpHandlerOptions): (request: Request) => Promise<Response> {
  const prefix = options.prefix ?? "/_e"
  const routes = new Map(options.routes.map(route => [route.def.name, route]))

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(prefix))
      return json(404, failure(new EndpointError("unknown route", "NOT_FOUND", 404)))

    const ctx = options.context
      ? await options.context(request)
      : {}
    const rest = url.pathname.slice(prefix.length).replace(/^\//, "")

    let body: unknown
    try {
      body = await request.json()
    }
    catch {
      return json(400, parseFailure(rest || undefined))
    }

    if (url.searchParams.has("batch")) {
      const calls = (body ?? {}) as Record<string, Call>
      const results = await Promise.all(
        Object.keys(calls)
          .sort((a, b) => Number(a) - Number(b))
          .map(key => runOne(routes, calls[key], ctx)),
      )
      const failed = results.some(item => item.status !== 200)
      return json(failed ? 207 : 200, results.map(item => item.body))
    }

    if (!rest)
      return json(404, failure(new EndpointError("missing endpoint name", "NOT_FOUND", 404)))

    const result = await runOne(routes, { name: rest, input: (body as { input?: unknown })?.input }, ctx)
    return json(result.status, result.body)
  }
}

/** 创建客户端传输 */
export function httpTransport(options: HttpTransportOptions): (name: string, input: unknown) => Promise<unknown> {
  const prefix = options.prefix ?? "/_e"
  const base = options.url.replace(/\/$/, "")
  const sender = options.fetch ?? globalThis.fetch

  return async function send(name: string, input: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(typeof options.headers === "function"
        ? options.headers()
        : options.headers),
    }
    const response = await sender(`${base}${prefix}/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ input }),
    })
    const body = await response.json()
    return unwrap(body)
  }
}
