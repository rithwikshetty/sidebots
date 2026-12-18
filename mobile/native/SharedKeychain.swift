import Foundation
import Security

/// What the app keeps in the Keychain group its extensions share, as
/// expo-secure-store saves it: service "app:no-auth", the value's name as the
/// account, and the value as text.
enum SharedKeychain {
  static func read(_ name: String) -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app:no-auth",
      kSecAttrGeneric as String: Data(name.utf8),
      kSecAttrAccount as String: Data(name.utf8),
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let stored = found as? Data else { return nil }
    return String(data: stored, encoding: .utf8)
  }
}
