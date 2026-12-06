# Loupe documentation

- [Features](features.md): connections, browsing, SQL, dashboards, plans, timeline, drift, activity.
- [How SQL runs](execution.md): Smart Run, transactions, Run Script, cancellation and unknown outcomes.
- [Loupe MCP](mcp.md): connecting coding agents, permissions, exports and tools.
- [Security model](security.md): what Loupe stores, where, and what it enforces.
- [Architecture](architecture.md): how the app is put together.
- [Development](development.md): building, dev databases and checks.
- [Brand](../brand/README.md): the app icon, mark, wordmark and colours.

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
