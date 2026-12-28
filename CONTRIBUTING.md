# Contributing

Questions and problems: open an issue. Say your system, `node --version`, what you did and what you saw.

For a change larger than a fix, open an issue before you write it: the kit stays small on purpose, and a piece enters it once two
apps need it.

## Where the kit is written

Here. The author's own launcher, which is private, takes a commit of `main` as any app takes a version: nothing is written there
first. So a change is public as soon as its branch is pushed, its commits' texts included.

## The checks

```
node --test tests/*.test.mjs        # create.mjs, the libraries' hashes, every step of the guide, and nothing private in a file
cd kit/web
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

The first command makes a real app and installs its dependencies, so it needs the network and a few minutes.

- A change of behaviour comes with its test.
- A change of anything in `kit/` raises `kit/VERSION`.
- `kit/template/ui/vendor/` holds other people's files: never edit them. To update a library, replace its files with the ones
  its maker published, its licence among them, and write its version, address and hashes in `kit/vendor.json`, and its version in
  `THIRD_PARTY_NOTICES.md`.
- A change of `kit/web/` raises the version in its `package.json`. One that asks something of the apps says so in
  `kit/web/README.md`, « What an update can ask of the app ».
- Tests use invented people, hosts and addresses (`example.org`).

What you send is under the kit's licence, MIT.
