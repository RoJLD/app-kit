# App kit

Start a small web app that runs on your own computer, with the parts every app needs already written: a server that answers
this computer alone, a store in one SQLite file, a page that installs on the desktop and opens offline, notifications, a
sign-in by passkey, and a way to update without losing data.

It was made for one person's household apps, then opened. It suits an app for you, your family or a small group. It is not a
framework for a public service with many users.

## Start

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) and git. Windows, macOS and Linux.

```
npm install --global pnpm@12.26.0
node create.mjs my-garden ../my-garden --name "My garden"
cd ../my-garden
pnpm install
pnpm start
```

Open <http://127.0.0.1:8820/>. The page says that its server answers. If the first command says `EACCES`, put `sudo` in front.

Then follow [Your first app](docs/getting-started.md): in five steps, a list you can add to, kept in the store, with its test.
To see the finished app first: `node example.mjs ../books-example`.

## What is in it

| Folder | What |
|---|---|
| `create.mjs` | makes an app, and brings the kit's later versions into it |
| `example.mjs` | makes the finished app of the guide; with `--full-window`, a garden whose plan fills the window |
| `kit/template-web/`, `kit/template/` | what a new app starts from: its server, its page, its tests, its CI |
| `kit/template-service/` | the same without a page: `--template service` |
| `kit/web/` | the shared code (`@hub/web-kit`), copied into each app: [its reference](kit/web/README.md) |
| `docs/` | [your first app](docs/getting-started.md), and [the rule for texts and screens](docs/textes-et-ecrans.md), in French |
| `contracts/` | two file formats the shared code writes, and the checker its tests use |

An app is yours alone: it holds a copy of the kit, and nothing in it calls home. You can stop using the kit at any time.

## What to know before you start

- **A new app's page is in French.** So are the default texts of the shared pieces (sign-in, notifications). The page is
  yours to translate: `web/index.html`, `web/app.js` and `web/offline.html`. Most shared pieces take a `text` or `texts` option.
- **An app answers this computer alone**, with no sign-in. Read
  [Opening an app to other people](docs/getting-started.md#opening-an-app-to-other-people) before you put it on a network.
- **Some comments and commands speak of « the hub » and « the brain ».** They are the author's own launcher and notebook.
  An app works without them. `ADR-…` in a comment names a design note that is not published either.
- `@hub/web-kit` is a name inside your app, not a package on npm: do not install it from there.
- The versions start at 0: a new one may ask your app for a change. [The reference](kit/web/README.md) lists them.

## Licence

MIT: see [LICENSE](LICENSE). Four libraries in `kit/template/ui/vendor/` keep their own licences:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Your app's licence is yours to choose.

Found a security problem? [SECURITY.md](SECURITY.md). Want to change the kit? [CONTRIBUTING.md](CONTRIBUTING.md).
