import process from "node:process"
import { httpTransport } from "@rpcrud/core/http"
import { endpoint } from "@rpcrud/core/pg"
import { adminApi, authApi, bookApi, loanApi } from "@/api"
import { log } from "@/logger"

const base = process.env.API_URL ?? "http://localhost:3000"
let token = ""

function authHeaders(): Record<string, string> {
  return token
    ? { authorization: `Bearer ${token}` }
    : {}
}

endpoint.transport(httpTransport({
  url: base,
  headers: authHeaders,
}))

function show(title: string, value: unknown): void {
  log.info(`\n## ${title}`)
  log.info(JSON.stringify(value, null, 2))
}

async function signIn(email: string, password: string): Promise<void> {
  const session = await authApi.login({ email, password })
  token = session.token
  show(`signed in as ${session.user.name} (${session.user.role})`, session.user)
}

async function main(): Promise<void> {
  await signIn("alice@example.com", "alice123")

  const page = await bookApi.search({ page: 1, size: 5 })
  show("books", page.items.map(book => `${book.id} ${book.title} (${book.availableCopies}/${book.totalCopies})`))

  const target = page.items.find(book => book.availableCopies > 0)
  if (!target)
    throw new Error("no book available in seed data")
  show(`borrowed "${target.title}"`, await bookApi.borrow({ bookId: target.id }))

  const mine = await loanApi.mine({})
  show("my loans", mine.items)
  const loan = mine.items[0]
  if (!loan)
    throw new Error("borrow did not create a loan")

  try {
    await adminApi.createBook({ title: "Sneaky", author: "nobody", isbn: "000" })
  }
  catch (error) {
    show("reader cannot create books", (error as Error).message)
  }

  await signIn("admin@example.com", "admin123")
  show("admin created a book", await adminApi.createBook({
    title: "Domain-Driven Design",
    author: "Eric Evans",
    isbn: "9780321125217",
    totalCopies: 2,
  }))
  show("all loans", (await adminApi.allLoans({})).items)

  await signIn("alice@example.com", "alice123")
  show("reader returns the book", await bookApi.giveBack({ loanId: loan.id }))
  show("book after return", await bookApi.get(target.id))
}

main().catch((error) => {
  log.info(error)
  process.exitCode = 1
})
