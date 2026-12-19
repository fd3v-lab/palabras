# Palabras

An offline-capable Spanish learning PWA: vocabulary and example sentences with spaced repetition, typed answers, and conjugation drills.

## Features

- Spaced-repetition (SRS) sessions over words and sentences
- Typed answers with accent-key row and diff-based feedback
- Neural Spanish text-to-speech via Piper (WASM, downloaded on demand)
- Verb conjugation engine and drills
- Installable PWA; all progress stored locally (IndexedDB / Dexie)
- Optional progress sync to a private GitHub repo (shared across devices and readable by an AI tutor)

## Run locally

```sh
npm install
npm run dev      # on Windows PowerShell use: npm.cmd run dev
npm test
```

`npm run dev|build|test` first generate `src/data/*.json` from `content/` and copy the ONNX/Piper WASM files into `public/vendor` (both git-ignored).

## Deploy (GitHub Pages)

1. Push to `main` of a GitHub repository.
2. In the repository, Settings -> Pages -> Source = **GitHub Actions**.
3. `.github/workflows/deploy.yml` runs tests and builds with `BASE_PATH=/<repo>/`; the app is served at `https://USER.github.io/REPO/`.

For a manual sub-path build: `BASE_PATH=/repo/ npm run build`.

## Install on a phone

- Android: Chrome -> menu -> Install app
- iPhone: Safari -> Share -> Add to Home Screen

Progress is stored per device. Use Settings -> Export / Import to move it between devices, or set up GitHub sync (below).

## Progress sync (GitHub)

Settings -> GitHub sync pushes `progress.json` and a tutor-readable `summary.md` to a private repo and merges changes from other devices.

1. Create a private repository, e.g. `palabras-progress` (with a `main` branch, e.g. initialised with a README).
2. github.com -> Settings -> Developer settings -> Fine-grained tokens -> Generate new token.
3. Repository access: Only select repositories -> `palabras-progress`. Repository permissions: Contents -> Read and write (nothing else).
4. In the app: Settings -> GitHub sync, enter `owner/repo`, branch and the token, press "Test connection" (it should say private and that the token can write), then "Sync now".

A Claude "Spanish tutor" session can read `summary.md` / `progress.json` and request reviews by writing `review-requests.json`:
`{ "requests": [ { "lemma": "tener", "reason": "mixed up persons", "at": "2026-12-19T18:00:00Z" } ] }`. Each request makes that word due again, once.

Security notes:
- The token is stored in this browser only (localStorage). It is never exported, written to the repo, or logged.
- Use a fine-grained token scoped to the single progress repo with Contents read/write only. Anyone with access to this browser profile can use it.
- If a device is lost, revoke the token on GitHub (Settings -> Developer settings -> Fine-grained tokens).

## Content

- `content/` - source data: `lemmas.json`, `words/`, `sentences/`, and `overrides.json` (manual corrections merged last)
- `content/DATA_SCHEMA.md` - format of the content files
- `scripts/build-content.mjs` merges these into `src/data/*.json`
