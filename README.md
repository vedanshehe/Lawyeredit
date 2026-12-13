# Lawyeredit

Lawyeredit is a debate forum about technology, engineering, and work. Readers can browse motions, compare arguments for and against, and follow questions through threaded replies. Members can publish debates, vote, save threads, and manage SDE and tech internship applications in a private tracker.

## Run locally

Use Node.js 22.19 or later in the repository root.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Register to write arguments, save threads, and use the tracker. The database is created automatically at `data/lawyeredit.sqlite`, with four sample debates to explore.

For a production build, run `npm run build` followed by `npm start`. Express serves the web app and API together at [http://127.0.0.1:5000](http://127.0.0.1:5000).

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Express port. Vite's development proxy targets port 5000. |
| `HOST` | `127.0.0.1` | Express bind address. |
| `DB_PATH` | `data/lawyeredit.sqlite` | SQLite file. Use `:memory:` for disposable runs. |
| `SEED_DEBATES` | `1` | Set to `0` to skip the sample content on a fresh database. |
| `SECURE_COOKIES` | `0` | Set to `1` when serving over HTTPS. |

For hosting, use HTTPS and a persistent volume for the database.

## Technical design

- **React, Vite, and TypeScript** share request and response concepts with an Express API. Zod validates incoming requests at runtime.
- **SQLite** enforces reply ownership by thread through a composite foreign key. A unique vote or bookmark per account and debate makes retries idempotent. Deleting a debate cascades to its arguments, votes, and bookmarks.
- **Account isolation** uses HTTP-only session cookies, scrypt password hashes, and account-scoped queries on tracker reads, updates, and deletes.
- **Internship tracker** records the company, role, posting URL, deadline, stage, and private notes. It supports manual tracking from Interested through Closed.

## Verify

```sh
npm run build
npm test
npx playwright install chromium
npm run test:browser
```

API integration tests cover authorization, foreign-key constraints, repeat votes, account isolation, and legacy imports. Playwright runs the main user flow and checks mobile search and filtering. GitHub Actions runs both suites.

Import [the Postman collection](postman/Lawyeredit.postman_collection.json) and run it with the cookie jar enabled. Start the API with `DB_PATH=:memory:` to keep the generated test account in a disposable database. You can also run the collection with Newman.

```sh
npx newman run postman/Lawyeredit.postman_collection.json
```

## Import the original MongoDB data

Export the original `users`, `posts`, and `replies` collections using MongoDB's `mongoexport --jsonArray` and the default relaxed Extended JSON mode. Save them locally as `users.json`, `posts.json`, and `replies.json`. Keep these exports outside version control because they contain email addresses and password hashes.

```sh
npm run import:legacy -- path/to/export-folder
```

The import uses `DB_PATH` and can run once per destination database. It preserves users, debates, authors, timestamps, and reply relationships. Old posts start in Public policy and old replies default to Question because the original data had no topic or stance. Existing passwords remain usable and upgrade to scrypt on the next successful sign-in. Users sign in again to establish a session on the rebuilt API.
