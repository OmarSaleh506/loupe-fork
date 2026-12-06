<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icon-dark.png">
    <img src=".github/assets/icon.png" width="112" alt="Loupe app icon">
  </picture>
</p>

<h1 align="center">Loupe</h1>

<p align="center">
  <strong>A closer look at PostgreSQL and MySQL.</strong><br>
  A native macOS database client for exploring data, writing SQL, building live dashboards,<br>
  and giving coding agents access you control.
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.webp">
  <img src=".github/assets/hero-light.webp" alt="Loupe browsing a PostgreSQL table, with column profiles and a record inspector open">
</picture>

<br>

## Install

Loupe runs on macOS 13 Ventura or later, on Apple Silicon and Intel Macs.

```sh
brew install --cask alidevs/tap/loupe
```

Update with `brew upgrade --cask loupe`. Or download `Loupe-X.Y.Z.zip` from [Releases](https://github.com/alidevs/loupe/releases), unzip it and move Loupe to Applications. Every release is signed with Developer ID and notarized by Apple; check a download against the `.sha256` file published with it:

```sh
shasum -a 256 -c Loupe-X.Y.Z.zip.sha256
```

Uninstalling (`brew uninstall --cask loupe`) removes only the app. Connections, history and settings stay in `~/Library/Application Support/dev.loupe.prototype`, and passwords in your login keychain; `brew uninstall --zap --cask loupe` also removes the settings and history, never the Keychain passwords.

## Every connection, at a glance

Connections are grouped by environment, so Production always looks like Production. Open one and browse with column profiles, filters checked as you type, references you can follow from row to row, and a JSON inspector that reads nested documents as a tree. Values come back exactly as the server renders them, timestamps and decimals included. Passwords stay in the macOS Keychain.

<p align="center"><img src=".github/assets/gallery.webp" width="640" alt="The Connection Gallery, grouped into connected, Production, Staging and Local"></p>

## SQL with a safety catch

The editor completes tables and columns, formats PostgreSQL and MySQL, and runs one statement or a whole script. A new query page is all editor; results open below once something runs, at a split you can drag. Drop a `.sql` file on the editor to open it: into an empty page, otherwise into a new one, never run. Reads run read-only, enforced by the server. A change runs in a transaction that waits for you: a bar above the workspace, wherever you go, says what is uncommitted and offers Commit or Roll Back, and closing the page, disconnecting or quitting asks first. Paste a script and Run: Production asks once before the change runs and once before it commits; elsewhere it runs straight away unless something in it needs saying (a change to every row of a table, a change outside the script's own transaction). Anything Smart Run cannot run safely is refused before anything is sent, each reason said once with the statements it stops, and nothing runs (Run Script, below, stays a separate choice in the Run menu): a table or database that does not exist (or that the account cannot see), metadata the server hides from the account (MySQL triggers without the TRIGGER privilege), or a change Roll Back could not undo, such as MySQL statements that commit on their own. A script with its own `BEGIN … COMMIT` runs as it is: Loupe's transaction takes the place of both, so its COMMIT still waits for yours. Statements before its BEGIN or after its COMMIT run in the same transaction: session statements and reads need no confirmation, and a read after COMMIT is marked as seeing pending changes (it runs before your Commit). A change outside the block, which would commit on its own, is held for your Commit too, after one confirmation saying so. Several blocks, a COMMIT before the BEGIN, ROLLBACK and savepoints stay refused. Session statements run on the transaction's own connection, so the statements after them see their effect and no other query does; they end with the transaction. On MySQL: `USE db` (unqualified names that follow resolve in that database, cross-database statements work as written), `SET @name = …` with any value and `SELECT … INTO @name` (what a value calls is checked like any statement; a string's character-set introducer and `COLLATE` are checked against the server's catalog), `SET NAMES` and session settings that leave the transaction alone (`foreign_key_checks`, `sql_mode`, `time_zone` and the like); `autocommit`, isolation, `sql_select_limit`, `sql_log_bin`, global and unknown settings stay refused, and so do character sets other than UTF-8 (`SET NAMES latin1`: Loupe sends and reads UTF-8, so the server would misread and store non-ASCII text wrongly). A setting that relaxes the database's own checks (`foreign_key_checks = 0`, `unique_checks = 0`, a `sql_mode` without `STRICT_TRANS_TABLES`; PostgreSQL's `session_replication_role = replica`) runs, after a confirmation that says what it does, and the transaction bar and Commit review keep saying it: the rows written meanwhile are kept unchecked. Roll Back undoes the table changes, not the assignments. On PostgreSQL: `SET` / `RESET` (`search_path`, a role, `SET CONSTRAINTS` …, not the transaction's own settings), and schema changes (`CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `COMMENT`, `GRANT`, `REVOKE`, `SELECT … INTO`), which PostgreSQL runs inside the transaction, so Roll Back undoes them; on Production the confirmation says that their tables stay locked until Commit or Roll Back. On PostgreSQL, `CREATE TEMP TABLE name (column type …) [ON COMMIT DROP]` runs in the transaction, so the statements after it can fill, read and join the table; Commit or Roll Back removes it. Only a column list of plain types with `NOT NULL`, `NULL`, literal `DEFAULT`s, `PRIMARY KEY`, `UNIQUE` and `COLLATE` is accepted (no `AS SELECT`, `LIKE`, foreign keys, `CHECK` or other options), and a name that a table, view or type on the search path already has is refused, so a temporary table never stands in for a permanent one. Rows written to temporary tables are counted apart: each result says whose rows it changed, as the server resolves the target in the transaction, and the transaction bar and Commit show persistent and temporary rows separately. A write whose target cannot be told (a `WITH`) counts as persistent, and one that may change rows it does not report (a trigger, rule, foreign-key cascade, view or a function from outside `pg_catalog`) makes the persistent count a minimum, with the statements listed. On MySQL, a DELETE, REPLACE, UPDATE or upsert whose target is referenced by a foreign key with `ON DELETE` / `ON UPDATE` `CASCADE`, `SET NULL` or `SET DEFAULT` reports "N rows affected or more" with the foreign keys that cause it; an UPDATE that assigns no indexed column, and a plain INSERT, never warns. MySQL shows a foreign key only to accounts with a privilege on its table, so for an account without a global privilege a cascade from a table it cannot see is reported as possible rather than ruled out. Cascades are never counted or estimated; triggers stay refused. Other MySQL schema changes go to Run Script (below). Reads share connections, so nothing a read runs may stay behind on its session after the read's ROLLBACK: a MySQL read that would change its session (`SELECT @x := …`, `SELECT … INTO @x`, any `SET`), a statement that is not a read (`FLUSH TABLES WITH READ LOCK`, `KILL`, `PREPARE`, `DEALLOCATE`, `LOAD`, `LISTEN` …) and a session lock (`GET_LOCK`, `pg_advisory_lock`; `pg_advisory_xact_lock` is released with the read and runs) are refused before they are sent, in the editor, exports, dashboards and for agents alike; so is a PostgreSQL `CREATE TEMP TABLE` outside a query page's transaction. A COMMIT whose answer never arrives, whether it reached the server or not, is reported as of unknown outcome, never as committed or rolled back, in query pages, cell edits and agents' writes alike.

What a read runs that its text does not show, a stored function called directly or through a view, is checked on the server after the read's ROLLBACK, in the same round trip: a connection left holding a session lock (MySQL `GET_LOCK`, PostgreSQL advisory locks), a statement prepared by SQL, or a changed MySQL setting (`time_zone`, `sql_mode`, `sql_select_limit` and others) is closed instead of reused, and its locks go with it. Reads that leave nothing keep their connection. When a write's outcome cannot be established (a COMMIT without an answer, or a MySQL error that can follow part of a commit; a MySQL schema change sent by an agent or Run Script that got no answer of the server's own), Loupe says it may have been applied and offers no way to send it again: a cell edit locks its Confirm and offers Reload row, AI Activity marks it "Outcome unknown", the history records "Outcome unknown", and Run Script, which watches a running statement from a second connection, stops waiting when the server has finished with it or cannot be reached.

Cancel and time limits reach a statement even when every connection of the session is running one: the stop request goes over a connection of its own, opened for it when first needed and kept a few minutes. A stop that arrives as its statement ends can never stop the next statement on that connection, which is not reused until the request has arrived or given up. Every change Loupe sends (Smart Run transactions, Run Script, agents' writes, cell edits) runs on a connection opened for it and closed after; shared connections only ever run reads. A transaction stopped, refused or lost says it was rolled back only when the server answered ROLLBACK; otherwise it says it was not committed and that the server discards it when it notices the connection closed. What remains possible on a shared connection: a value a stored function stores in a MySQL user variable (`@x`), which no account can see without performance_schema access, stays for later reads on that connection that read the same variable; MySQL session settings outside the ones compared (about 25, those that change what Loupe's statements read or do) and PostgreSQL `dblink` connections are not detected either. None of these reach a change, which never runs on a shared connection.

**Run Script** runs a script the way the mysql or psql client would: every statement in order, exactly as written, on a connection of its own, with the database's own transactions. Its `BEGIN`, `COMMIT`, `ROLLBACK` and savepoints are sent like any statement, several transaction blocks and mixed DDL and DML run as they are, MySQL commits implicitly around schema changes as it always does, and `USE`, session variables, prepared statements (`PREPARE` / `EXECUTE` / `DEALLOCATE`, also of SQL the script builds) and verification `SELECT`s work for the rest of the run, with nothing of Loupe's sent on that connection between two statements, so `ROW_COUNT()` and `SHOW WARNINGS` see only the script's own statements. MySQL `DELIMITER` lines are followed as the mysql client follows them (never sent), and a routine's `BEGIN … END` body (MySQL procedures, functions, triggers and events, PostgreSQL `BEGIN ATOMIC`) stays one statement with or without them, so EF Core's idempotent migration scripts run as generated. The session starts as a client's does (UTF-8, the server's own time zone and `sql_mode`), with a 30 s wait for another session's lock. The Run menu keeps the two ways apart: Smart Run for the current statement, the selected SQL, checked statements or the entire script, and Run Script for the entire script or the selected SQL. When Smart Run cannot hold a script in its transaction, its sheet says why, once per reason, and runs nothing: Run Script is only ever chosen from the Run menu. One confirmation comes first, read from the statements alone: the databases the script names (`USE`, `database.table`, the default database), the statements that decide theirs as they run (a `CALL`, an `EXECUTE` of SQL built at run time), what changes, the transactions and where MySQL commits implicitly, what commits as it runs and cannot be rolled back, what removes data (`DROP`, `TRUNCATE`, `DELETE` or `UPDATE` without `WHERE`), and a script that ends inside a transaction (rolled back when it ends, as a client's would be). It says first that the script controls its own commits: no Commit or Roll Back bar follows. On Production its button reads Confirm & Run; nothing is typed or ticked. The run stops at the first error; Cancel stops the running statement and the rest; nothing is ever retried. The results show each statement's rows or count and whether its change was committed, rolled back or is of unknown outcome, decided from the script's own transaction statements, MySQL's implicit commits, MySQL tables without transactions (a change to a MyISAM or MEMORY table is kept as it runs, whatever the transaction does), and, when the run ends, what the server says (a failed MySQL schema change may already have committed what came before it). What Loupe needs to know meanwhile (a table's storage engine, the SQL in the variable a `PREPARE` takes) it reads over a second connection; without the privilege to read a variable in `performance_schema`, an `EXECUTE` of it is left to the server's word at the end. A statement whose answer never comes, because the connection was lost or the server finished with it and the answer went missing, is unknown, and so is what it would have committed. History keeps every run under Script runs, saved as it goes: each statement's shape (values masked), outcome and error, and a run Loupe stopped in the middle of is marked interrupted at the next launch. The Migration Runner runs of Loupe 0.14 show there too, read from `migrations.json` as they were. Run Script is only for people: agents have no way to it.

<p align="center"><img src=".github/assets/sql.webp" width="760" alt="The SQL editor with a join over orders and customers and its results"></p>

## Dashboards from plain SQL

Each chart is a query. Pick from KPIs, lines, bars, donuts, heatmaps, funnels, calendars and more, add typed variables, and refresh on a schedule. Widget queries run read-only and bounded, and Production never polls faster than once a minute.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/dashboard-dark.webp">
  <img src=".github/assets/dashboard-light.webp" alt="A dashboard with revenue KPIs, a weekly revenue chart, orders by status, revenue by brand and a traffic heatmap">
</picture>

## Loupe MCP

Claude Code, OpenCode and OMP can query your databases through Loupe instead of holding credentials of their own. Set each one up from **Settings → AI Access**; Loupe writes its entry into the agent's own configuration and keeps the agent's identity in the Keychain.

<p align="center"><img src=".github/assets/mcp-access.webp" width="720" alt="Settings, AI Access: the service switch and per-connection permissions"></p>

- **Opt-in.** The service is off and every connection is Disabled until you enable it. Agents only reach Loupe while it is open, over a local socket.
- **Read-only by default.** Statements are checked before they run and executed in read-only transactions, with time, row and size limits.
- **Writes on request.** Read & write asks for Touch ID or your password and lasts until Loupe quits.
- **Dashboards, if you allow it.** With “Allow agents to manage dashboards” on, agents build and edit dashboards (queries, charts, variables, layout) on the connections they can read; open dashboards update as they work. It never lets a query write.
- **Exports, if you allow it.** With “Allow agents to export results to files” on, an agent streams a read's whole result to a CSV or JSON Lines file in Loupe's own exports folder (readable by you alone, deleted after 7 days and swept at every launch), within export limits, instead of paging through it. Production needs its own switch (off until you turn it on) and has its own, lower limits that editing `mcp.json` cannot raise. An agent that stops waiting leaves nothing running and no file behind. On PostgreSQL an export's transaction carries settings that let the server end it by itself if Loupe crashes, freezes or loses the network (`statement_timeout`, `idle_in_transaction_session_timeout`, `tcp_user_timeout`, and `transaction_timeout` on 17+). Those act on the server's own connection, so a Production export runs only where that connection is Loupe's: PostgreSQL 12 or later on Linux, reached directly, with the server seeing Loupe's own socket as its client. Production exports through PgBouncer, a tunnel, a proxy or NAT, on older or non-Linux servers, and every Production MySQL export are refused. CSV cells that a spreadsheet would run as formulas are prefixed with `'`.
- **SQL for you to run.** An agent can hand over a statement or a whole script without interrupting you: it waits above the workspace until you open it in a query page, marked as the agent's and showing the connection and whether it is Production, in the database the agent named, else the connection's configured one (the one its queries read). Nothing runs and nothing connects until you do; Smart Run and its confirmations apply as to anything you type.
- **Everything recorded.** AI Activity lists each operation, its SQL and its outcome, separate from your own query history. Values in the SQL (strings, numbers, comments) and in server errors are masked there, so the record shows which statement ran, not the data it carried.

These are guard rails, not a sandbox. A database function can still have side effects, so a database user that can only read is the strongest protection; Loupe cannot control what an agent does with a terminal or with credentials found elsewhere.

<p align="center"><img src=".github/assets/mcp-activity.webp" width="860" alt="AI Activity: every agent operation, with a blocked write selected"></p>

## See how your data fits together

**Query Plans** read EXPLAIN in plain English and point at what may be slow.

<p align="center"><img src=".github/assets/plan.webp" width="760" alt="A PostgreSQL query plan explained in plain English, with an index insight"></p>

**Entity Timeline** rebuilds a record's history from the rows that point at it.

<p align="center"><img src=".github/assets/timeline.webp" width="760" alt="Entity Timeline: one user's journey rebuilt from related rows"></p>

**Schema Drift** compares two databases and explains what each difference means for a migration.

<p align="center"><img src=".github/assets/drift.webp" width="860" alt="Schema Drift findings between a staging and a production schema"></p>

**Relationships** maps a table's keys in both directions.

<p align="center"><img src=".github/assets/relationships.webp" width="760" alt="Relationships: the tables that reference attempts, and its columns"></p>

## When the database is slow

**Activity** (<kbd>⌘7</kbd>) shows what the server is doing now: every session with its state, how long its statement and transaction have run, and what it waits for. Blocking chains lead from each waiting session to the one holding it up, including a session sitting idle inside an open transaction. It reads only the server's monitoring views with your own account, says when that account sees less than the whole server, and never kills or cancels anything.

**Slow and unreliable networks.** A session signs in once and reuses its connections: on a link with 2.5 s round trips a table's first rows arrive in about 35 s instead of 55–60. How long a new connection may take to sign in follows the link as it is now, not as it was when the session opened, so a network that slows down keeps working; a pool whose connections are all running statements still says so after 10 s, and an unreachable server is said at once. A network that goes silent without closing anything never leaves Loupe waiting forever: an unanswered connection is replaced, a statement ends at its time limit, the health check says "Not responding", and a COMMIT whose answer never came is reported as unknown, never as committed or rolled back. Nothing you ran is ever sent twice.

## Made for the Mac

Loupe's own Rosewood palette in light and dark, plus Rosé Pine, Catppuccin, Vesper and Cyberdream, all set in Geist. Native window chrome, optional Liquid Glass (the title bar, sidebar and status bar on the Mac's glass, tinted with the theme, while tables, editors and documents stay solid; with its own Increase Contrast), a command palette on <kbd>⌘P</kbd>, a connection switcher on <kbd>⌘K</kbd>, and keyboard shortcuts for almost everything.

<p align="center"><img src=".github/assets/themes.webp" width="720" alt="Settings, Appearance: theme previews for Default, Rosé Pine, Catppuccin and Vesper"></p>

<br>

## Connecting an agent

1. Open **Settings → AI Access** and turn on **Loupe MCP**.
2. Give each connection agents may use **Read-only** (or **Read & write**, which asks for Touch ID or your password and lasts until Loupe quits). Every connection starts **Disabled**.
3. Next to your agent, press **Set up**. Loupe creates an identity for it (its secret stays in the Keychain) and adds a `loupe` server to the agent's own configuration:

   | Agent | Configuration Loupe updates |
   |---|---|
   | Claude Code | `~/.claude.json`, through `claude mcp add-json` |
   | OpenCode | `~/.config/opencode/opencode.json` (or `.jsonc`) |
   | OMP | `~/.omp/agent/mcp.json` |

   **Copy configuration** gives you the same entry to paste anywhere else. It starts Loupe's own executable as a stdio bridge:

   ```json
   { "type": "stdio", "command": "/Applications/Loupe.app/Contents/MacOS/loupe", "args": ["mcp", "--client", "<id>"] }
   ```

The bridge reaches Loupe over a Unix socket in its application support folder (`0600`, your account only), so agents work only while Loupe is open. **Revoke** ends an agent's sessions and removes its entry.

**Tools.** `list_connections`, `list_databases`, `list_tables`, `describe_table`, `sample_rows`, `execute_query` (optionally streaming a whole result to a CSV or JSON Lines file), `explain_query` and `open_in_loupe` (hands SQL to your editor without running it), plus, when you allow agents to manage dashboards, `list_dashboards`, `get_dashboard`, `preview_dashboard_query`, `create_dashboard`, `update_dashboard`, `delete_dashboard`, `add_dashboard_widget`, `update_dashboard_widget`, `remove_dashboard_widget` and `manage_dashboard_variables`.

## Architecture

A [Tauri 2](https://tauri.app) app: a React and TypeScript interface over a Rust backend that owns every database session. The interface never holds a connection or a password; it asks the backend, which checks what each statement may do before it runs.

```
src/                 React UI: browse, sql, dash, drift, plan, timeline, shell (settings, gallery)
src-tauri/src/
  db.rs              sessions, read-only execution, cancellation, exact values (sqlx)
  tx.rs              write transactions (one per query page) and what may run in them
  script.rs          Run Script: scripts run as written, with the database's own transactions
  introspect.rs      catalog reading;  plan.rs  EXPLAIN;  drift/  schema comparison
  dash.rs            dashboard queries with bound variables
  mcp/               Loupe MCP: socket server, bridge, tools, permissions, AI Activity
  settings.rs        connections (JSON) and passwords (macOS Keychain)
dev/                 Docker dev databases, synthetic seeds and checks
scripts/             release build, verification, notices, publishing
```

Connections, history and dashboards live in `~/Library/Application Support/dev.loupe.prototype/`; passwords live only in your login keychain.

## Development

**Prerequisites:** macOS 13 or later, Rust (stable), Node.js with npm, Docker for the dev databases, and [Bun](https://bun.sh) for the checks.

```sh
npm install
npm run tauri dev       # the app, with Vite on http://localhost:1420
npm run build           # type-check and build the frontend
npm run tauri build -- --bundles app   # Loupe.app in src-tauri/target/release/bundle/macos
```

**Dev databases.** PostgreSQL 16 on `127.0.0.1:55442` and MySQL 8.4 on `127.0.0.1:53316`, seeded with synthetic data for every feature (user `loupe`, password `loupe-dev`, read only). The first start takes about a minute. [`dev/README.md`](dev/README.md) lists every fixture.

```sh
docker compose -f dev/docker-compose.yml up -d
```

**Checks.** Unit tests, live tests against the dev databases (the schema-drift ones also need the extra containers described in `dev/README.md`), and the frontend checks, one per `dev/*-check.ts`:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --test-threads=1
npx tsc --noEmit -p .
for f in dev/*-check.ts; do bun "$f"; done
```

Debug builds keep their data apart from an installed Loupe and refuse to run outside `dev/sandbox.sh`, so development never touches your real connections or Keychain.

**Releases** are signed with Developer ID, notarized and published here with one command; see [RELEASING.md](RELEASING.md).

## Contributing

Issues and pull requests are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) first. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Licence

Loupe is released under the [MIT License](LICENSE). It includes open-source software and theme palettes credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
