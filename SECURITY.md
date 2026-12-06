# Security policy

Loupe holds database credentials and can give coding agents access to databases, so security reports matter to us.

## Reporting a vulnerability

Report privately through GitHub: on [alidevs/loupe](https://github.com/alidevs/loupe), open **Security → Report a
vulnerability**. Please do not open a public issue or pull request for a vulnerability.

Include the Loupe version, your macOS version, the steps to reproduce and what an attacker gains. Loupe is maintained
by one person, so responses are best effort: reports are read and acknowledged as soon as possible, and fixes for
confirmed vulnerabilities take priority over other work. Once a fix is released, the advisory is published with
credit to you unless you prefer otherwise.

## Supported versions

Only the latest release receives security fixes. Update with `brew upgrade --cask loupe`.

## In scope

- Reading or extracting saved passwords or Loupe MCP client secrets.
- Running a write where Loupe promised a read-only execution, or bypassing a Production confirmation.
- Loupe MCP: an agent reaching a connection it was not granted, writing without a Read & write grant, or another
  local user or process using Loupe's socket.
- SQL shown to the user that differs from the SQL that runs.
- Code execution through content Loupe displays (query results, JSON, plans, imported files).

## Out of scope

- What an agent does with a terminal or with credentials it finds elsewhere; database functions with side effects
  called by a permitted read. The README calls these guard rails, not a sandbox.
- Attacks that need administrator access to the Mac or an already compromised user account.
- Vulnerabilities in a database server itself.
