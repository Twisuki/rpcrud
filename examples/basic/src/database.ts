import { PGlite } from "@electric-sql/pglite"
import { entity } from "@rpcrud/core/pg"
import { drizzle } from "drizzle-orm/pglite"
import { BookEntity, UserEntity } from "@/entities"
import { hashPassword } from "@/security"

const SCHEMA = `
  create table users (
    id            serial primary key,
    name          text not null,
    email         text not null unique,
    password_hash text not null,
    role          text not null default 'user'
  );
  create table books (
    id               serial primary key,
    title            text not null,
    author           text not null,
    isbn             text not null,
    total_copies     integer not null default 1,
    available_copies integer not null default 1
  );
  create table loans (
    id          serial primary key,
    book_id     integer not null,
    user_id     integer not null,
    status      text not null default 'borrowed',
    returned_at integer
  );
`

async function seed(): Promise<void> {
  await UserEntity.create({
    name: "Admin",
    email: "admin@example.com",
    passwordHash: hashPassword("admin123"),
    role: "admin",
  })
  await UserEntity.create({
    name: "Alice",
    email: "alice@example.com",
    passwordHash: hashPassword("alice123"),
  })
  await BookEntity.create({
    title: "The Design of Everyday Things",
    author: "Don Norman",
    isbn: "9780465050659",
    totalCopies: 3,
    availableCopies: 3,
  })
  await BookEntity.create({
    title: "The Pragmatic Programmer",
    author: "Andrew Hunt",
    isbn: "9780135957059",
    totalCopies: 2,
    availableCopies: 2,
  })
  await BookEntity.create({
    title: "Refactoring",
    author: "Martin Fowler",
    isbn: "9780134757599",
    totalCopies: 1,
    availableCopies: 1,
  })
}

/** 建表, 绑定默认数据库并写入种子数据 */
export async function setupDatabase(): Promise<void> {
  const client = new PGlite()
  await client.exec(SCHEMA)
  entity.connect(drizzle(client))
  await seed()
}
