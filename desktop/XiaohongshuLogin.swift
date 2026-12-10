import CryptoKit
import Foundation

/// Both regional sites give anonymous visitors a web_session. Only their own top-level page
/// can confirm that the current session is a member; CLI account checks reuse that observation.
struct XiaohongshuLogin {
  static let domesticLoginURLString = "https://www.xiaohongshu.com/login"
  static let domesticLoginURL = URL(string: domesticLoginURLString)!
  static let rednoteBlockedBannerText = "已阻止自动跳往国际版 RedNote，保持在小红书国内站登录"
  static let visitRednoteButtonTitle = "仍访问 RedNote"

  let defaults: UserDefaults
  static let shared = Self(
    defaults: UserDefaults(suiteName: "app.fetchy.desktop.sign-in") ?? .standard)
  static let pageState = """
    (() => {
      const app = document.querySelector('[data-v-app]')?.__vue_app__ ??
        document.querySelector('#app')?.__vue_app__;
      const live = app?.config?.globalProperties?.$pinia?.state?.value?.user;
      const unwrap = value => value?.__v_isRef === true ? value.value : value;
      const user = unwrap(live ?? window.__INITIAL_STATE__?.user);
      const info = unwrap(user?.userInfo);
      if (info?.guest === true) return 'guest';
      if (unwrap(user?.loggedIn) === true &&
          (info?.guest === false || (typeof info?.userId === 'string' && info.userId.length > 0)))
        return 'member';
      return 'unknown';
    })()
    """

  static func isDomesticHost(_ host: String?) -> Bool {
    guard let raw = host?.lowercased(), !raw.isEmpty else { return false }
    return raw == "xiaohongshu.com" || raw.hasSuffix(".xiaohongshu.com")
      || raw == "xhslink.com" || raw.hasSuffix(".xhslink.com")
  }

  static func isRednoteHost(_ host: String?) -> Bool {
    guard let raw = host?.lowercased(), !raw.isEmpty else { return false }
    return raw == "rednote.com" || raw.hasSuffix(".rednote.com")
  }

  static func isDomesticLoginURL(_ url: URL?) -> Bool {
    guard let url, isDomesticHost(url.host) else { return false }
    let path = url.path.lowercased()
    return path == "/login" || path.hasPrefix("/login/")
  }

  static func region(_ host: String) -> String? {
    let lower = host.lowercased()
    if lower == "xiaohongshu.com" || lower.hasSuffix(".xiaohongshu.com") {
      return "xiaohongshu.com"
    }
    if lower == "rednote.com" || lower.hasSuffix(".rednote.com") {
      return "rednote.com"
    }
    return nil
  }

  static func pageHost(_ url: URL?) -> String? {
    guard let url, url.scheme == "https", url.port == nil || url.port == 443,
      url.user == nil, url.password == nil, let host = url.host?.lowercased(), region(host) != nil
    else { return nil }
    return host
  }

  private func key(_ profile: UUID, _ region: String) -> String {
    "verified-web-session.\(profile.uuidString).\(region)"
  }

  private func fingerprint(_ cookie: HTTPCookie) -> String {
    let bytes = Data([cookie.domain, cookie.path, cookie.value].joined(separator: "\u{0}").utf8)
    return Data(SHA256.hash(data: bytes)).base64EncodedString()
  }

  func forget(_ profile: UUID) {
    for region in ["xiaohongshu.com", "rednote.com"] {
      defaults.removeObject(forKey: key(profile, region))
    }
  }

  /// Mark only live cookies applicable to the observed page. Never store cookie values or user IDs.
  func observe(_ state: String, cookies: [HTTPCookie], host: String, profile: UUID) {
    guard let region = Self.region(host) else { return }
    let name = key(profile, region)
    if state == "guest" {
      if defaults.object(forKey: name) != nil { defaults.removeObject(forKey: name) }
    } else if state == "member" {
      let fingerprints = cookies.filter {
        $0.name == "web_session" && $0.matches(host: host)
          && ($0.expiresDate.map { $0 > Date() } ?? true)
      }.map(fingerprint)
      if !fingerprints.isEmpty { defaults.set(fingerprints, forKey: name) }
    }
  }

  /// Other sites keep their own sign-in rules. An unverified regional web_session never leaves WebKit.
  func mayUse(_ cookie: HTTPCookie, profile: UUID) -> Bool {
    let domain = cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain
    guard cookie.name == "web_session", let region = Self.region(domain) else { return true }
    let known = defaults.stringArray(forKey: key(profile, region)) ?? []
    return (cookie.expiresDate.map { $0 > Date() } ?? true) && known.contains(fingerprint(cookie))
  }
}

extension HTTPCookie {
  func matches(host: String) -> Bool {
    if domain.hasPrefix(".") { return host == String(domain.dropFirst()) || host.hasSuffix(domain) }
    return host == domain
  }
}
