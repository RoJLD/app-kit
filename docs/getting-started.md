# Your first app

You will make a list of books to read: a page, a server and a store on your computer. It takes five steps. The kit's tests run
every step of this page, so what you read here is what works.

You need [Node.js](https://nodejs.org) 24 or later and git. Check with `node --version`.

## 1. Make the app

In the kit's folder:

```
npm install --global pnpm@12.26.0
node create.mjs books ../books --name "Books"
cd ../books
pnpm install
pnpm start
```

Open <http://127.0.0.1:8820/>. The page is in French, and says « Son serveur répond : oui ». Stop the server with Ctrl+C.

If the first command says `EACCES` (Linux, macOS), your system keeps that folder for its administrator: run it again with `sudo`
in front. The other commands never need it.

The app has colours of its own, drawn from its id. To give it one that comes from its subject, make it with
`--colour "#b4532a"`, or run `pnpm look --colour "#b4532a"` then `pnpm icons` in its folder. Until then `pnpm texts`, and the app's CI with
it, says that nobody chose its colours.

If port 8820 is taken, make the app with `--port 8830`, or start it with `pnpm start --port 8830`.

## 2. Give it a table

The store is one SQLite file, `data/app.db`. Each file of `migrations/` runs once, in name order, when the server starts.
Two are there already, for the notifications. Never change one that has run: add another.

<!-- new: migrations/0003_books.sql -->
```sql
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  added_at TEXT NOT NULL
);
```

## 3. Give it routes

<!-- new: src/books.ts -->
```ts
import { randomUUID } from "node:crypto";
import type { SqlDb } from "@hub/web-kit/store";
import { Hono } from "hono";

export function booksRoutes(db: SqlDb): Hono {
  const app = new Hono();
  app.get("/api/books", async (c) => c.json(await db.all("SELECT id, title FROM books ORDER BY added_at, id")));
  app.post("/api/books", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const title = String((body as { title?: unknown } | null)?.title ?? "").trim();
    if (!title || title.length > 200) return c.json({ error: "a title of 1 to 200 characters" }, 400);
    const id = randomUUID();
    await db.run("INSERT INTO books (id, title, added_at) VALUES (?, ?, ?)", [id, title, new Date().toISOString()]);
    return c.json({ id, title }, 201);
  });
  return app;
}
```

Always pass values as `?` parameters, never inside the SQL text.

Then plug it into the server, `src/node/server.ts`. After the line that imports `createApp`, add the second line:

<!-- after: src/node/server.ts -->
```ts
import { createApp } from "../app.ts";
import { booksRoutes } from "../books.ts";
```

And after the line that calls it, the same:

<!-- after: src/node/server.ts -->
```ts
const routes = createApp();
routes.route("/", booksRoutes(db));
```

## 4. Show it on the page

In `web/index.html`, at the top of its content:

<!-- after: web/index.html -->
```html
<main class="wrap">
<form id="add-book"><label>Title <input name="title" required maxlength="200"></label> <button>Add</button></form>
<ul id="books"></ul>
<script type="module" src="/books.js"></script>
```

The page's security policy refuses a script written inside the HTML, so the code goes in its own file:

<!-- new: web/books.js -->
```js
const list = document.getElementById("books");
const form = document.getElementById("add-book");

async function show() {
  const books = await (await fetch("/api/books")).json();
  // textContent, never innerHTML: a title is shown as text, whatever it holds.
  list.replaceChildren(...books.map((book) => Object.assign(document.createElement("li"), { textContent: book.title })));
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = form.elements.title.value;
  const answer = await fetch("/api/books", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
  if (!answer.ok) return;
  form.reset();
  await show();
});

await show();
```

The page also opens when the server is off, from the files its service worker keeps. Tell it about the new one, in the `SHELL`
list of `web/sw.js`:

<!-- swap: web/sw.js -->
```js
"/index.html", "/app.js", OFFLINE
"/index.html", "/app.js", "/books.js", OFFLINE
```

In the same file, raise the number at the end of `VERSION`. Do it each time you change `SHELL`, or the browser keeps the old list.

Start it again with `pnpm start`, and add a book. Stop the server and start it once more: the book is still there.

## 5. Test it

<!-- new: tests/books.test.ts -->
```ts
import { fileURLToPath } from "node:url";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { memoryDb } from "@hub/web-kit/testing";
import { expect, it } from "vitest";
import { booksRoutes } from "../src/books.ts";

const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
const add = (title: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });

it("keeps the books in the order they came, and refuses one without a title", async () => {
  const app = booksRoutes(sqliteDb(memoryDb(migrations)));
  expect((await app.request("/api/books", add("Emma"))).status).toBe(201);
  expect((await app.request("/api/books", add("  "))).status).toBe(400);
  expect(await (await app.request("/api/books")).json()).toMatchObject([{ title: "Emma" }]);
});
```

```
pnpm test
pnpm lint
pnpm typecheck
```

Your app is ready to keep in git: `git init`, then commit everything, `pnpm-lock.yaml` and `vendor/` too. `data/` stays out.

## Every day

Build it once, then open it without a terminal window to keep:

```
pnpm build
node tools/app.mjs open
```

| Command | What |
|---|---|
| `node tools/app.mjs open` | copies the data, starts the server when it is off, opens the page |
| `node tools/app.mjs stop` | stops it |
| `node tools/app.mjs status` | its version, whether it runs, its copies |
| `node tools/app.mjs copy` | a checked copy of the store, now, in `data/backups/` |

On Windows, `.\install.ps1 -Alone` shows what an installation would do, and `.\install.ps1 -Alone -Apply` does it: the
dependencies, an icon on the desktop and a folder in the Start menu.

The copies are on the same disk as the data. Copy `data/` elsewhere from time to time, with the server stopped.

## Opening an app to other people

A new app answers this computer alone, and asks nobody to sign in. **Do not put a proxy or a tunnel in front of it as it is**:
everything in it would be open to whoever has the address.

To let someone in, the app needs the sign-in first. The reference explains each piece:
[who can reach the app](../kit/web/README.md) (`@hub/web-kit/opening`), accounts and passkeys (`@hub/web-kit/accounts`), and who
may do what (`@hub/web-kit/access`).

If the app keeps money, health or secrets, say so once, and nothing will open it to the internet: `"open_at_most": "private"` in
`kit.json`, and `atMost: "private"` in `createOpening`.

## Notifications

`pnpm push-keys` shows what is missing, and `pnpm push-keys --apply` makes the keys. The public one goes into `push.json`. The
private one goes into `.brain/secrets/` in your home folder, never in the app's. Then write a contact of yours in `push.json`,
as `"subject": "mailto:you@example.org"`: the browsers' push services ask for it.

## Taking a new version of the kit

In the kit's folder, take the new version (`git pull`), then:

```
node create.mjs --update ../books
```

It replaces `vendor/hub-web-kit/` and nothing else but the version in `kit.json`. It refuses when someone edited that folder.
Then, in the app, `pnpm install` and `pnpm test`. The files you own (the page, the server, `ui/`, `devkit/`) are never touched:
[what an update can ask of the app](../kit/web/README.md#what-an-update-can-ask-of-the-app) says when one has to change.
