// One-off move of Loupe's Keychain items from the Apple Development signature to Developer ID (see RELEASING.md).
//
// Items in the login keychain trust the designated requirement (DR) of the app that created them. Items made by the
// Apple Development build trust only that certificate, so a Developer ID build would get a prompt per item, and the
// MCP grants (read with prompts off) would be reset. This tool, signed with the Apple Development certificate (which
// satisfies the old DR) but carrying a DR that both certificates satisfy, re-creates every item: the new items trust
// that DR, so the installed Apple Development build and the Developer ID build both read them without prompts.
//
//   swiftc -O scripts/keychain-migrate.swift -o /tmp/keychain-migrate
//   codesign -f -s "Apple Development: …" -i dev.loupe.prototype -r="$(cat scripts/loupe.dr)" /tmp/keychain-migrate
//   /tmp/keychain-migrate check dev.loupe.prototype      # read-only: what a migration would do
//   /tmp/keychain-migrate migrate dev.loupe.prototype
//
// KEYCHAIN (last argument) defaults to the login keychain; every operation targets that one file.
// Never prompts: Keychain UI is off, so an item that would need approval stops the run before anything changes.
// Secrets are never printed (except `get`, which the tests use on disposable items).
// Resumable: each item is copied to ACCOUNT.loupe-migrating before the original is replaced; a later run finishes
// or undoes whatever an interrupted run left.
import Foundation
import Security

let args = CommandLine.arguments
func die(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }
guard args.count >= 3 else {
    die("usage: keychain-migrate check|migrate|list|purge SERVICE [KEYCHAIN] | put SERVICE ACCOUNT SECRET [KEYCHAIN] | get SERVICE ACCOUNT [KEYCHAIN]")
}
let mode = args[1], service = args[2]
let kcArg = ["put": 5, "get": 4][mode] ?? 3
SecKeychainSetUserInteractionAllowed(false)
var keychain: SecKeychain?
if args.count > kcArg {
    if SecKeychainOpen(args[kcArg], &keychain) != errSecSuccess { die("cannot open \(args[kcArg])") }
} else if SecKeychainCopyDomainDefault(.user, &keychain) != errSecSuccess {
    die("no default keychain")
}
let kc = keychain!
func path(_ k: SecKeychain) -> String {
    var len: UInt32 = 1024
    var buf = [CChar](repeating: 0, count: 1024)
    return SecKeychainGetPath(k, &len, &buf) == errSecSuccess ? String(cString: buf) : "?"
}
let kcPath = path(kc)
let suffix = ".loupe-migrating"
// Fault injection for the audit test only: stop right after STEP (copy|delete|recreate) of ACCOUNT.
let failAt = ProcessInfo.processInfo.environment["KCM_FAIL_AT"]

func msg(_ s: OSStatus) -> String { "\(s) \((SecCopyErrorMessageString(s, nil) as String?) ?? "")" }
func base(_ account: String? = nil, everywhere: Bool = false) -> [String: Any] {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
    if let a = account { q[kSecAttrAccount as String] = a }
    if !everywhere { q[kSecMatchSearchList as String] = [kc] }
    return q
}
/// (account, keychain path) of every item of SERVICE in the user's search list, or only in KEYCHAIN.
func items(everywhere: Bool = false) -> [(String, String)] {
    var q = base(everywhere: everywhere)
    q[kSecMatchLimit as String] = kSecMatchLimitAll
    q[kSecReturnAttributes as String] = true
    q[kSecReturnRef as String] = true
    var out: CFTypeRef?
    let s = SecItemCopyMatching(q as CFDictionary, &out)
    if s == errSecItemNotFound { return [] }
    guard s == errSecSuccess, let rows = out as? [[String: Any]] else { die("list failed: \(msg(s))") }
    return rows.map { row in
        var k: SecKeychain?
        SecKeychainItemCopyKeychain(row[kSecValueRef as String] as! SecKeychainItem, &k)
        return (row[kSecAttrAccount as String] as? String ?? "", k.map(path) ?? "?")
    }.sorted { $0.0 < $1.0 }
}
struct KcError: Error { let status: OSStatus }
func get(_ a: String) -> Result<Data, KcError> {
    var q = base(a)
    q[kSecReturnData as String] = true
    var out: CFTypeRef?
    let s = SecItemCopyMatching(q as CFDictionary, &out)
    return s == errSecSuccess ? .success(out as! Data) : .failure(KcError(status: s))
}
func read(_ a: String) -> Data? { if case .success(let d) = get(a) { return d } else { return nil } }
func exists(_ a: String) -> Bool { SecItemCopyMatching(base(a) as CFDictionary, nil) == errSecSuccess }
func put(_ a: String, _ d: Data) -> OSStatus {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: a, kSecAttrLabel as String: service, kSecValueData as String: d,
                            kSecUseKeychain as String: kc]
    return SecItemAdd(q as CFDictionary, nil)
}
// SecItemDelete answers errSecInvalidOwnerEdit for these items; deleting the item reference works.
func del(_ a: String) -> OSStatus {
    var q = base(a)
    q[kSecReturnRef as String] = true
    var out: CFTypeRef?
    let s = SecItemCopyMatching(q as CFDictionary, &out)
    return s == errSecSuccess ? SecKeychainItemDelete(out as! SecKeychainItem) : s
}
func must(_ s: OSStatus, _ what: String) { if s != errSecSuccess { die("\(what): \(msg(s))") } }
func step(_ name: String, _ a: String) { if failAt == "\(name):\(a)" { die("KCM_FAIL_AT: stopped after \(name) of \(a)") } }

/// Everything a migration needs to know, checked before any change; dies on anything it cannot handle unattended.
func plan() -> (secrets: [(String, Data)], leftovers: [String]) {
    let here = items()
    let elsewhere = items(everywhere: true).filter { $0.1 != kcPath }
    if !elsewhere.isEmpty { die("items of \(service) also live in \(Set(elsewhere.map { $0.1 })); move or remove them first. Nothing was changed.") }
    let names = here.map { $0.0 }
    if Set(names).count != names.count { die("duplicate accounts in \(kcPath); nothing was changed") }
    let leftovers = names.filter { $0.hasSuffix(suffix) }
    var secrets: [(String, Data)] = []
    for a in names where !a.hasSuffix(suffix) {
        switch get(a) {
        case .success(let d): secrets.append((a, d))
        case .failure(let e): die("cannot read \(a) without a prompt (\(msg(e.status))); nothing was changed")
        }
    }
    for t in leftovers {
        guard let copy = read(t) else { die("cannot read the copy \(t); nothing was changed") }
        let a = String(t.dropLast(suffix.count))
        if let cur = secrets.first(where: { $0.0 == a })?.1, cur != copy {
            die("\(a) and its copy \(t) differ; decide which is right by hand. Nothing was changed.")
        }
    }
    return (secrets, leftovers)
}

switch mode {
case "list":
    print(items().count, "items")
case "purge":
    // Test cleanup: removes every item of a disposable service. Never Loupe's own.
    guard service != "dev.loupe.prototype" else { die("refusing to purge Loupe's own items") }
    for (a, _) in items() { must(del(a), "delete \(a)") }
    print("purged")
case "put":
    must(put(args[3], args[4].data(using: .utf8)!), "put")
case "get":
    switch get(args[3]) {
    case .success(let d): print(String(decoding: d, as: UTF8.self))
    case .failure(let e): die("get: \(msg(e.status))")
    }
case "check":
    let p = plan()
    print("\(kcPath): \(p.secrets.count) items readable without prompts, \(p.leftovers.count) left by an interrupted run; ready to migrate")
case "migrate":
    let p = plan()
    // Finish an interrupted run: the copy holds the secret; re-create the original if it is gone.
    for t in p.leftovers {
        let a = String(t.dropLast(suffix.count)), copy = read(t)!
        if !exists(a) { must(put(a, copy), "restore \(a) from \(t)") }
        guard read(a) == copy else { die("\(a) reads back wrong; its copy \(t) holds the secret") }
        must(del(t), "remove \(t)")
    }
    // The secret always exists in at least one item: copy, replace, verify, then drop the copy.
    for (a, d) in p.secrets {
        must(put(a + suffix, d), "copy \(a)"); step("copy", a)
        must(del(a), "delete \(a) (its copy \(a + suffix) holds the secret)"); step("delete", a)
        must(put(a, d), "re-create \(a) (its copy \(a + suffix) holds the secret)"); step("recreate", a)
        guard read(a) == d else { die("\(a) reads back wrong; its copy \(a + suffix) holds the secret") }
        must(del(a + suffix), "remove copy of \(a)")
    }
    print("migrated \(p.secrets.count) items in \(kcPath)")
default:
    die("unknown mode \(mode)")
}
