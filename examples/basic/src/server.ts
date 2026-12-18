import { Buffer } from "node:buffer"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, resolve, sep } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { createHttpHandler } from "@rpcrud/core/http"
import { endpoint } from "@rpcrud/core/pg"
import { adminApi, authApi, bookApi, loanApi } from "@/api"
import { setupDatabase } from "@/database"
import { log } from "@/logger"

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
}

const publicDir = fileURLToPath(new URL("../public", import.meta.url))

async function readBody(body: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of body) {
    chunks.push(typeof chunk === "string"
      ? Buffer.from(chunk)
      : chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

function toHeaders(headers: Record<string, string | string[] | undefined>): Headers {
  const result = new Headers()
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined)
      continue
    result.set(key, Array.isArray(value)
      ? value.join(",")
      : value)
  }
  return result
}

async function serveStatic(pathname: string): Promise<Response> {
  const relative = pathname === "/"
    ? "index.html"
    : decodeURIComponent(pathname.slice(1))
  const target = resolve(publicDir, relative)
  if (!target.startsWith(publicDir + sep))
    return new Response("forbidden", { status: 403 })
  try {
    const content = await readFile(target)
    return new Response(new Uint8Array(content), {
      headers: { "content-type": MIME[extname(target)] ?? "application/octet-stream" },
    })
  }
  catch {
    return new Response("not found", { status: 404 })
  }
}

async function main(): Promise<void> {
  await setupDatabase()
  const routes = endpoint.mount(authApi, bookApi, loanApi, adminApi)
  const handleRpc = createHttpHandler({
    routes,
    context: request => ({ headers: request.headers }),
  })

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
      const response = url.pathname.startsWith("/_e")
        ? await handleRpc(new Request(url, {
            method: req.method,
            headers: toHeaders(req.headers),
            body: req.method === "GET" || req.method === "HEAD"
              ? undefined
              : await readBody(req),
          }))
        : await serveStatic(url.pathname)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    }
    catch (error) {
      log.info(error)
      res.writeHead(500, { "content-type": "text/plain" })
      res.end("internal server error")
    }
  })

  const port = Number(process.env.PORT ?? 3000)
  server.listen(port, () => {
    log.info(`library example listening on http://localhost:${port}`)
  })
}

main().catch((error) => {
  log.info(error)
  process.exitCode = 1
})
