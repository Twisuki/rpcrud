import { entity } from "@rpcrud/core/pg"
import { integer, serial, text } from "drizzle-orm/pg-core"

/** 用户 */
export const UserEntity = entity.define(
  "users",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    passwordHash: entity.internal(text("password_hash").notNull()),
    role: entity.protect(entity.readOnly(text("role").notNull().default("user"))),
  },
  {
    promote: entity.transition({ field: "role", from: "user", to: "admin" }),
  },
  {
    query: {
      filter: {
        email: ["eq"],
        role: ["eq"],
      },
      sort: ["id", "name"],
      page: { size: 20, maxSize: 100 },
    },
  },
)

/** 书籍 */
export const BookEntity = entity.define(
  "books",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    author: text("author").notNull(),
    isbn: text("isbn").notNull(),
    totalCopies: integer("total_copies").notNull().default(1),
    availableCopies: entity.protect(entity.readOnly(integer("available_copies").notNull().default(1))),
  },
  {
    takeCopy: entity.action({
      guard: row => row.availableCopies > 0,
      apply: row => ({ availableCopies: row.availableCopies - 1 }),
    }),
    addCopy: entity.action({
      guard: row => row.availableCopies < row.totalCopies,
      apply: row => ({ availableCopies: row.availableCopies + 1 }),
    }),
  },
  {
    query: {
      filter: {
        title: ["eq", "like"],
        author: ["eq", "like"],
        availableCopies: ["gte", "lte"],
      },
      sort: ["id", "title", "author"],
      page: { size: 10, maxSize: 50 },
    },
  },
)

/** 借阅记录 */
export const LoanEntity = entity.define(
  "loans",
  {
    id: serial("id").primaryKey(),
    bookId: integer("book_id").notNull(),
    userId: integer("user_id").notNull(),
    status: entity.protect(entity.readOnly(text("status").notNull().default("borrowed"))),
    returnedAt: integer("returned_at"),
  },
  {
    markReturned: entity.transition({
      from: "borrowed",
      to: "returned",
      set: () => ({
        returnedAt: Math.floor(Date.now() / 1000),
      }),
    }),
  },
  { primaryStatus: "status" },
)
