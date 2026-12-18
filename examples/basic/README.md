# example-basic

A small library management app built on `@rpcrud/core`, with no web framework on either side.

- Backend: `node:http` + `createHttpHandler` from `@rpcrud/core/http`, PGlite in memory, Drizzle.
- Frontend: one `index.html` and one `app.js`, served by the same process.
- Typed client: `src/client.ts`, a Node script that calls the endpoints through `httpTransport`.

## Run

```bash
pnpm install
pnpm --filter @rpcrud/core build

# terminal 1, serves http://localhost:3000
pnpm --filter example-basic start

# terminal 2, runs the typed client against the server
pnpm --filter example-basic client
```

`PORT` changes the server port, `API_URL` points the client elsewhere.

## Accounts

| email             | password | role  |
| ----------------- | -------- | ----- |
| alice@example.com | alice123 | user  |
| admin@example.com | admin123 | admin |

## Endpoints

| endpoint                                                     | anonymous | user     | admin    |
| ------------------------------------------------------------ | --------- | -------- | -------- |
| `auth.register` / `auth.login`                               | yes       | yes      | yes      |
| `auth.me`                                                    | no        | yes      | yes      |
| `books.list` / `books.search` / `books.get`                  | no        | yes      | yes      |
| `books.borrow`                                               | no        | yes      | yes      |
| `books.giveBack`                                             | no        | own loan | any loan |
| `loans.mine`                                                 | no        | yes      | yes      |
| `admin.createBook` / `admin.updateBook` / `admin.removeBook` | no        | no       | yes      |
| `admin.promote`                                              | no        | no       | yes      |
| `admin.allLoans`                                             | no        | no       | yes      |

## Wire format

The browser page calls the protocol directly, one POST per endpoint, `Authorization: Bearer <token>`:

```http
POST /_e/books.borrow
content-type: application/json
authorization: Bearer <token>

{ "input": { "bookId": 1 } }
```

```json
{ "result": { "data": { "loan": { "id": 1, "status": "borrowed" }, "book": { "id": 1 } } } }
```

Failures come back as an error envelope with `code`, `httpStatus` and optional `issues`, which `httpTransport` turns back into `endpoint.Error`.

## What the model covers

- `UserEntity`: `passwordHash` is `internal`, `role` is `protect(readOnly(...))` so only the `promote` action can change it.
- `BookEntity`: `availableCopies` is `protect(readOnly(...))`; `takeCopy` / `addCopy` actions carry the stock guards.
- `LoanEntity`: `status` moves through the `markReturned` transition, which also stamps `returnedAt`.
- `books.borrow` / `books.giveBack` are custom mutations combining two entities and the signed-in user from `ctx`.
- Role checks live in endpoint middleware (`requireAuth`, `requireAdmin`), so a reader hitting `admin.*` gets 403 without any handler code.

## Known limits

- PGlite is in memory and sessions are held in a `Map`, so a restart resets everything and only one process can serve.
- Borrowing and returning read then write without a transaction; core has no transaction API yet.
- Date columns are avoided on purpose: drizzle-zod derives `z.date()` and the value does not survive JSON as a `Date`. The example stores unix seconds in `integer` columns instead.
- `books.search` maps `like` to SQL `LIKE`, which is case sensitive on PostgreSQL.
- The browser page cannot use the typed client yet: importing an endpoint module pulls in the entity definitions and `node:crypto`. Only the Node client gets type sharing.
