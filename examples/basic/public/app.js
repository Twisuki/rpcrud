const state = {
  token: localStorage.getItem("token") ?? "",
  user: localStorage.getItem("user")
    ? JSON.parse(localStorage.getItem("user"))
    : null,
  query: "",
}

const byId = id => document.getElementById(id)

async function call(name, input) {
  const response = await fetch(`/_e/${name}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(state.token
        ? { authorization: `Bearer ${state.token}` }
        : {}),
    },
    body: JSON.stringify({ input }),
  })
  const body = await response.json()
  if (body.error) {
    const error = new Error(body.error.message)
    error.status = body.error.data.httpStatus
    throw error
  }
  return body.result.data
}

function setMessage(text) {
  byId("message").textContent = text ?? ""
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[char])
}

function renderShell() {
  const signedIn = Boolean(state.token && state.user)
  byId("auth-section").hidden = signedIn
  byId("books-section").hidden = !signedIn
  byId("loans-section").hidden = !signedIn
  byId("logout").hidden = !signedIn
  byId("create-form").hidden = !signedIn || state.user.role !== "admin"
  byId("who").textContent = signedIn
    ? `${state.user.name} (${state.user.role})`
    : ""
}

function renderBooks(books) {
  byId("book-rows").innerHTML = books.map((book) => {
    const actions = [
      book.availableCopies > 0
        ? `<button type="button" data-action="borrow" data-id="${book.id}">Borrow</button>`
        : "<span class=\"muted\">out</span>",
      state.user?.role === "admin"
        ? `<button type="button" data-action="remove" data-id="${book.id}">Delete</button>`
        : "",
    ].join(" ")
    return `<tr><td>${book.id}</td><td>${escapeHtml(book.title)}</td><td>${escapeHtml(book.author)}</td><td>${escapeHtml(book.isbn)}</td><td>${book.availableCopies} / ${book.totalCopies}</td><td>${actions}</td></tr>`
  }).join("")
}

function renderLoans(loans) {
  byId("loan-rows").innerHTML = loans.map((loan) => {
    const actions = loan.status === "borrowed"
      ? `<button type="button" data-action="return" data-id="${loan.id}">Return</button>`
      : ""
    return `<tr><td>${loan.id}</td><td>${loan.userId}</td><td>${loan.bookId}</td><td>${loan.status}</td><td>${actions}</td></tr>`
  }).join("")
}

async function loadBooks() {
  const input = state.query
    ? {
        filter: {
          title: { like: state.query },
        },
        page: 1,
        size: 50,
      }
    : { page: 1, size: 50 }
  renderBooks((await call("books.search", input)).items)
}

async function loadLoans() {
  const page = state.user?.role === "admin"
    ? await call("admin.allLoans", {})
    : await call("loans.mine", {})
  renderLoans(page.items)
}

async function refresh() {
  await Promise.all([
    loadBooks(),
    loadLoans(),
  ])
}

function saveSession(session) {
  state.token = session.token
  state.user = session.user
  localStorage.setItem("token", session.token)
  localStorage.setItem("user", JSON.stringify(session.user))
}

function clearSession() {
  state.token = ""
  state.user = null
  localStorage.removeItem("token")
  localStorage.removeItem("user")
}

byId("login-form").addEventListener("submit", async (event) => {
  event.preventDefault()
  setMessage("")
  const form = new FormData(event.currentTarget)
  try {
    saveSession(await call("auth.login", {
      email: form.get("email"),
      password: form.get("password"),
    }))
    renderShell()
    await refresh()
  }
  catch (error) {
    setMessage(error.message)
  }
})

byId("logout").addEventListener("click", () => {
  clearSession()
  renderShell()
  renderBooks([])
  renderLoans([])
})

byId("search-form").addEventListener("submit", async (event) => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  state.query = String(form.get("q") ?? "")
  try {
    setMessage("")
    await loadBooks()
  }
  catch (error) {
    setMessage(error.message)
  }
})

byId("book-rows").addEventListener("click", async (event) => {
  const button = event.target.closest("button")
  if (!button)
    return
  const id = Number(button.dataset.id)
  try {
    setMessage("")
    if (button.dataset.action === "borrow")
      await call("books.borrow", { bookId: id })
    if (button.dataset.action === "remove")
      await call("admin.removeBook", id)
    await refresh()
  }
  catch (error) {
    setMessage(error.message)
  }
})

byId("loan-rows").addEventListener("click", async (event) => {
  const button = event.target.closest("button")
  if (!button)
    return
  try {
    setMessage("")
    await call("books.giveBack", {
      loanId: Number(button.dataset.id),
    })
    await refresh()
  }
  catch (error) {
    setMessage(error.message)
  }
})

byId("create-form").addEventListener("submit", async (event) => {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  try {
    setMessage("")
    await call("admin.createBook", {
      title: form.get("title"),
      author: form.get("author"),
      isbn: form.get("isbn"),
      totalCopies: Number(form.get("totalCopies") ?? 1),
    })
    event.currentTarget.reset()
    await refresh()
  }
  catch (error) {
    setMessage(error.message)
  }
})

renderShell()
if (state.token) {
  refresh().catch((error) => {
    setMessage(error.message)
    if (error.status === 401) {
      clearSession()
      renderShell()
    }
  })
}
