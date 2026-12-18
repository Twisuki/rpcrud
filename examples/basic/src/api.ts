import type { ServerMiddleware } from "@rpcrud/core/pg"
import { endpoint } from "@rpcrud/core/pg"
import { and, desc, eq } from "drizzle-orm"
import { z } from "zod"
import { BookEntity, LoanEntity, UserEntity } from "@/entities"
import { hashPassword, issueToken, resolveToken, verifyPassword } from "@/security"

const SessionSchema = z.object({
  token: z.string(),
  user: UserEntity.schema.response,
})

const LoanPageSchema = z.object({
  items: z.array(LoanEntity.schema.response),
  total: z.number(),
})

const LoanWithBookSchema = z.object({
  loan: LoanEntity.schema.response,
  book: BookEntity.schema.response,
})

const requireAuth: ServerMiddleware = async (ctx, next) => {
  const header = (ctx.headers as Headers | undefined)?.get("authorization")
  const token = header?.replace(/^Bearer\s+/i, "")
  const userId = token
    ? resolveToken(token)
    : undefined
  const user = userId === undefined
    ? null
    : await UserEntity.get(userId)
  if (!user)
    throw new endpoint.Error("sign in required", "UNAUTHORIZED", 401)
  ctx.user = user
  return next()
}

const requireAdmin: ServerMiddleware = async (ctx, next) => {
  if (ctx.user?.role !== "admin")
    throw new endpoint.Error("admin only", "FORBIDDEN", 403)
  return next()
}

const authApi = endpoint.group({ namespace: "auth" }, {
  register: endpoint.mutation({
    name: "auth.register",
    input: z.object({
      name: z.string().min(1),
      email: z.email(),
      password: z.string().min(6),
    }),
    output: SessionSchema,
    handler: async ({ input }) => {
      const existing = await UserEntity.query({
        where: eq(UserEntity.table.email, input.email),
        limit: 1,
      })
      if (existing.length > 0)
        throw new endpoint.Error("email already registered", "EMAIL_TAKEN", 409)
      const user = await UserEntity.create({
        name: input.name,
        email: input.email,
        passwordHash: hashPassword(input.password),
      })
      return {
        token: issueToken(user.id),
        user: UserEntity.toDto(user),
      }
    },
  }),
  login: endpoint.mutation({
    name: "auth.login",
    input: z.object({
      email: z.string(),
      password: z.string(),
    }),
    output: SessionSchema,
    handler: async ({ input }) => {
      const [user] = await UserEntity.query({
        where: eq(UserEntity.table.email, input.email),
        limit: 1,
      })
      if (!user || !verifyPassword(input.password, user.passwordHash))
        throw new endpoint.Error("invalid credentials", "UNAUTHORIZED", 401)
      return {
        token: issueToken(user.id),
        user: UserEntity.toDto(user),
      }
    },
  }),
  me: endpoint.query({
    name: "auth.me",
    input: z.object({}),
    output: UserEntity.schema.response,
    handler: ({ ctx }) => UserEntity.toDto(ctx.user),
  }).use(requireAuth),
})

const bookApi = endpoint.group({
  namespace: "books",
  middleware: [requireAuth],
}, {
  list: endpoint.list(BookEntity),
  search: endpoint.search(BookEntity),
  get: endpoint.get(BookEntity),
  borrow: endpoint.mutation({
    name: "books.borrow",
    input: z.object({
      bookId: z.number().int(),
    }),
    output: LoanWithBookSchema,
    handler: async ({ input, ctx }) => {
      const book = await BookEntity.get(input.bookId)
      if (!book)
        throw new endpoint.Error("book not found", "NOT_FOUND", 404)
      const active = await LoanEntity.query({
        where: and(
          eq(LoanEntity.table.userId, ctx.user.id),
          eq(LoanEntity.table.bookId, input.bookId),
          eq(LoanEntity.table.status, "borrowed"),
        ),
        limit: 1,
      })
      if (active.length > 0)
        throw new endpoint.Error("you already have this book on loan", "CONFLICT", 409)
      const updated = await BookEntity.dispatch(input.bookId, "takeCopy")
      if (!updated)
        throw new endpoint.Error("book not found", "NOT_FOUND", 404)
      const loan = await LoanEntity.create({ bookId: input.bookId, userId: ctx.user.id })
      return {
        loan: LoanEntity.toDto(loan),
        book: BookEntity.toDto(updated),
      }
    },
  }),
  giveBack: endpoint.mutation({
    name: "books.giveBack",
    input: z.object({
      loanId: z.number().int(),
    }),
    output: LoanWithBookSchema,
    handler: async ({ input, ctx }) => {
      const loan = await LoanEntity.get(input.loanId)
      if (!loan)
        throw new endpoint.Error("loan not found", "NOT_FOUND", 404)
      if (loan.status !== "borrowed")
        throw new endpoint.Error("loan already returned", "CONFLICT", 409)
      if (loan.userId !== ctx.user.id && ctx.user.role !== "admin")
        throw new endpoint.Error("you can only return your own loans", "FORBIDDEN", 403)
      const closed = await LoanEntity.dispatch(loan.id, "markReturned")
      const book = await BookEntity.dispatch(loan.bookId, "addCopy")
      if (!closed || !book)
        throw new endpoint.Error("loan data is inconsistent", "CONFLICT", 409)
      return {
        loan: LoanEntity.toDto(closed),
        book: BookEntity.toDto(book),
      }
    },
  }),
})

const loanApi = endpoint.group({
  namespace: "loans",
  middleware: [requireAuth],
}, {
  mine: endpoint.query({
    name: "loans.mine",
    input: z.object({}),
    output: LoanPageSchema,
    handler: async ({ ctx }) => {
      const loans = await LoanEntity.query({
        where: eq(LoanEntity.table.userId, ctx.user.id),
        orderBy: [
          desc(LoanEntity.table.id),
        ],
      })
      return {
        items: loans.map(loan => LoanEntity.toDto(loan)),
        total: loans.length,
      }
    },
  }),
})

const adminApi = endpoint.group({
  namespace: "admin",
  middleware: [requireAuth, requireAdmin],
}, {
  createBook: endpoint.create(BookEntity).handle(async ({ input }) => {
    const totalCopies = input.totalCopies ?? 1
    const book = await BookEntity.create({ ...input, totalCopies, availableCopies: totalCopies })
    return BookEntity.toDto(book)
  }),
  updateBook: endpoint.update(BookEntity),
  removeBook: endpoint.remove(BookEntity),
  promote: endpoint.dispatch(UserEntity, "promote"),
  allLoans: endpoint.query({
    name: "admin.allLoans",
    input: z.object({}),
    output: LoanPageSchema,
    handler: async () => {
      const loans = await LoanEntity.query({
        orderBy: [
          desc(LoanEntity.table.id),
        ],
      })
      return {
        items: loans.map(loan => LoanEntity.toDto(loan)),
        total: loans.length,
      }
    },
  }),
})

export { adminApi, authApi, bookApi, loanApi }
