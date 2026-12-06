// The identity migration helper, shipped as Loupe.app/Contents/Helpers/loupe-identity-migrate (scripts/release.sh).
//
// Loupe was dev.loupe.prototype until 0.15.3 and is io.github.alidevs.loupe since 0.15.4. The Keychain items an earlier
// Loupe made trust only code signed with the old identifier: the new Loupe would get one prompt per item, and AI access
// (whose grants are read with prompts off) would turn itself off. This helper is signed with the old identifier, so those
// items open to it without a prompt, and with the designated requirement in scripts/helper.dr: Loupe's new identity, or
// code with the old identifier that also carries this helper's embedded Info.plist key (LoupeRole). The items it creates
// trust that requirement, so they open to the new Loupe and this helper only, never to an earlier Loupe.
//
// It does one thing. For each account named on stdin (one per line), when the new service has no item for it, it copies
// the old item into the new service. It takes no arguments, never prompts (Keychain UI is off), never changes or deletes
// an existing item, and never writes a secret anywhere but the new Keychain item. One line per account on stdout:
//   account<TAB>copied        the old item was copied
//   account<TAB>present       the new service already has an item: left as it is (it may be newer)
//   account<TAB>absent        no old item
//   account<TAB>unreadable N  the old item would need a prompt (OSStatus N): not copied
//   account<TAB>failed N      the Keychain refused (OSStatus N): not copied
// Exit 0; 75 when the keychain is locked (nothing was read or written); 64 on arguments or malformed input.
import Foundation
import Security

#if PROBE
// dev/identity-migrate-test.sh only: disposable services in a throwaway keychain.
let env = ProcessInfo.processInfo.environment
let oldService = env["PROBE_OLD"]!, newService = env["PROBE_NEW"]!
var probeKeychain: SecKeychain?
if SecKeychainOpen(env["PROBE_KEYCHAIN"]!, &probeKeychain) != errSecSuccess { exit(70) }
let keychain = probeKeychain
#else
let oldService = "dev.loupe.prototype", newService = "io.github.alidevs.loupe"
let keychain: SecKeychain? = nil // the user's search list; new items go to the default keychain, as Loupe's own do
#endif

guard CommandLine.arguments.count == 1 else { exit(64) }
SecKeychainSetUserInteractionAllowed(false)

// Accounts: Loupe's connection ids, "mcp-grants", "mcp-client.<id>". Anything else is not Loupe's request.
let input = FileHandle.standardInput.readDataToEndOfFile()
guard input.count <= 1 << 20, let text = String(data: input, encoding: .utf8) else { exit(64) }
let accounts = text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
guard accounts.count <= 10_000, Set(accounts).count == accounts.count,
      accounts.allSatisfy({ $0.utf8.count <= 200 && $0.unicodeScalars.allSatisfy { $0.value > 0x20 && $0.value != 0x7f } })
else { exit(64) }

var status = SecKeychainStatus()
var target = keychain
if target == nil, SecKeychainCopyDefault(&target) != errSecSuccess { exit(75) }
if SecKeychainGetStatus(target, &status) != errSecSuccess || status & UInt32(kSecUnlockStateStatus) == 0 { exit(75) }

func query(_ service: String, _ account: String) -> [String: Any] {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: account]
    if let kc = keychain { q[kSecMatchSearchList as String] = [kc] }
    return q
}

var out = ""
for account in accounts {
    let line: String
    let present = SecItemCopyMatching(query(newService, account) as CFDictionary, nil)
    if present == errSecSuccess {
        line = "present"
    } else if present != errSecItemNotFound {
        line = "failed \(present)"
    } else {
        var q = query(oldService, account)
        q[kSecReturnData as String] = true
        var data: CFTypeRef?
        let read = SecItemCopyMatching(q as CFDictionary, &data)
        if read == errSecItemNotFound {
            line = "absent"
        } else if read != errSecSuccess {
            line = "unreadable \(read)"
        } else {
            var add: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: newService,
                                      kSecAttrAccount as String: account, kSecAttrLabel as String: newService,
                                      kSecValueData as String: data as! Data]
            if let kc = keychain { add[kSecUseKeychain as String] = kc }
            let added = SecItemAdd(add as CFDictionary, nil)
            line = added == errSecSuccess ? "copied" : added == errSecDuplicateItem ? "present" : "failed \(added)"
        }
    }
    out += "\(account)\t\(line)\n"
}
FileHandle.standardOutput.write(out.data(using: .utf8)!)
