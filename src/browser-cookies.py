#!/usr/bin/env python3
"""Extract cookies for an explicit list of hosts from a local browser."""

from __future__ import annotations

import ctypes
import glob
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time

BROWSER_ALIASES = {
    'ego-lite': 'ego',
    'egolite': 'ego',
    'google-chrome': 'chrome',
    'msedge': 'edge',
}

BROWSER_LABELS = {
    'ego': 'Ego Lite',
    'chrome': 'Chrome',
    'arc': 'Arc',
    'safari': 'Safari',
    'edge': 'Edge',
    'firefox': 'Firefox',
    'brave': 'Brave',
    'chromium': 'Chromium',
    'vivaldi': 'Vivaldi',
    'opera': 'Opera',
}

STANDARD_YT_DLP_BROWSERS = {
    'chrome',
    'safari',
    'edge',
    'firefox',
    'brave',
    'chromium',
    'vivaldi',
    'opera',
}

SUPPORTED = STANDARD_YT_DLP_BROWSERS | {'ego', 'arc'}

MAC_CHROMIUM_CONFIG = {
    'ego': {
        'dir': 'Citro Labs/ego lite',
        'service': 'ego safe storage',
        'account': 'ego',
        'supports_profiles': True,
    },
    'chrome': {
        'dir': 'Google/Chrome',
        'service': 'Chrome Safe Storage',
        'account': 'Chrome',
        'supports_profiles': True,
    },
    'arc': {
        'dir': 'Arc/User Data',
        'service': 'Arc Safe Storage',
        'account': 'Arc',
        'supports_profiles': True,
    },
    'edge': {
        'dir': 'Microsoft Edge',
        'service': 'Microsoft Edge Safe Storage',
        'account': 'Microsoft Edge',
        'supports_profiles': True,
    },
    'brave': {
        'dir': 'BraveSoftware/Brave-Browser',
        'service': 'Brave Safe Storage',
        'account': 'Brave',
        'supports_profiles': True,
    },
    'chromium': {
        'dir': 'Chromium',
        'service': 'Chromium Safe Storage',
        'account': 'Chromium',
        'supports_profiles': True,
    },
    'vivaldi': {
        'dir': 'Vivaldi',
        'service': 'Vivaldi Safe Storage',
        'account': 'Vivaldi',
        'supports_profiles': True,
    },
    'opera': {
        'dir': 'com.operasoftware.Opera',
        'service': 'Opera Safe Storage',
        'account': 'Opera',
        'supports_profiles': False,
    },
}


def matches_host(host: str, domain: str) -> bool:
    h = host.lower().strip()
    d = domain.lower().strip()
    if not h or not d:
        return False
    if d.startswith('.'):
        return h == d[1:] or h.endswith(d)
    return h == d


def emit_error(code: str, message: str) -> None:
    sys.stdout.write(json.dumps({'ok': False, 'error': code, 'message': message}))
    sys.exit(1)


def parse_browser_spec(raw: str) -> tuple[str, str | None]:
    text = raw.strip()
    if ':' in text:
        name, profile = text.split(':', 1)
        profile = profile.strip() or None
    else:
        name, profile = text, None
    normalized = BROWSER_ALIASES.get(name.strip().lower(), name.strip().lower())
    return normalized, profile


def safe_profile_name(profile: str) -> bool:
    return (
        bool(profile)
        and '/' not in profile
        and '\\' not in profile
        and profile not in ('.', '..')
        and '\0' not in profile
    )


def mac_app_support() -> str:
    return os.path.expanduser('~/Library/Application Support')


def chromium_profiles(browser_dir: str, supports_profiles: bool) -> tuple[list[tuple[str, str, float]], str | None]:
    """Return [(profile_name, cookies_db_path, mtime), ...] ordered by last_used then mtime desc."""
    if not os.path.isdir(browser_dir):
        return [], None
    if not supports_profiles:
        for rel in ('Cookies', os.path.join('Network', 'Cookies')):
            db = os.path.join(browser_dir, rel)
            if os.path.isfile(db):
                return [('Default', db, os.path.getmtime(db))], 'Default'
        return [], None

    last_used = None
    local_state = os.path.join(browser_dir, 'Local State')
    try:
        with open(local_state, 'r', encoding='utf-8') as f:
            state = json.load(f)
        candidate = state.get('profile', {}).get('last_used')
        if isinstance(candidate, str) and safe_profile_name(candidate):
            last_used = candidate
    except Exception:
        pass

    found: list[tuple[str, str, float]] = []
    try:
        entries = os.listdir(browser_dir)
    except OSError:
        entries = []
    for entry in entries:
        if entry != 'Default' and not entry.startswith('Profile '):
            continue
        prof_dir = os.path.join(browser_dir, entry)
        if not os.path.isdir(prof_dir):
            continue
        for rel in ('Cookies', os.path.join('Network', 'Cookies')):
            db = os.path.join(prof_dir, rel)
            if os.path.isfile(db):
                found.append((entry, db, os.path.getmtime(db)))
                break

    found.sort(key=lambda item: (item[0] != last_used, -item[2]))
    default_profile = found[0][0] if found else None
    return found, default_profile


def list_browsers() -> list[dict]:
    detected: list[dict] = []
    if sys.platform == 'darwin':
        base = mac_app_support()
        for bid, cfg in MAC_CHROMIUM_CONFIG.items():
            bdir = os.path.join(base, cfg['dir'])
            profiles, default_profile = chromium_profiles(bdir, cfg['supports_profiles'])
            if profiles:
                detected.append(
                    {
                        'id': bid,
                        'label': BROWSER_LABELS[bid],
                        'profiles': [p[0] for p in profiles],
                        'defaultProfile': default_profile,
                        'lastUsedAt': max(p[2] for p in profiles),
                    }
                )
        for safari_db in (
            os.path.expanduser('~/Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies'),
            os.path.expanduser('~/Library/Cookies/Cookies.binarycookies'),
        ):
            if os.path.exists(safari_db):
                try:
                    mtime = os.path.getmtime(safari_db)
                except OSError:
                    mtime = 0.0
                detected.append(
                    {
                        'id': 'safari',
                        'label': BROWSER_LABELS['safari'],
                        'profiles': [],
                        'defaultProfile': None,
                        'lastUsedAt': mtime,
                    }
                )
                break
        ff_dir = os.path.expanduser('~/Library/Application Support/Firefox/Profiles')
        if os.path.isdir(ff_dir):
            ff_dbs = glob.glob(os.path.join(ff_dir, '*', 'cookies.sqlite'))
            if ff_dbs:
                detected.append(
                    {
                        'id': 'firefox',
                        'label': BROWSER_LABELS['firefox'],
                        'profiles': [os.path.basename(os.path.dirname(p)) for p in ff_dbs],
                        'defaultProfile': None,
                        'lastUsedAt': max(os.path.getmtime(p) for p in ff_dbs),
                    }
                )
    else:
        for bid in ('chrome', 'chromium', 'firefox', 'edge', 'brave', 'vivaldi', 'opera'):
            detected.append(
                {
                    'id': bid,
                    'label': BROWSER_LABELS[bid],
                    'profiles': [],
                    'defaultProfile': None,
                    'lastUsedAt': 0.0,
                }
            )
    detected.sort(key=lambda item: -item['lastUsedAt'])
    return detected


def mac_keychain_password(service: str, account: str, non_interactive: bool) -> tuple[bytes | None, str | None]:
    """Return (password_bytes, error_code). Never logs or returns secret on error."""
    if non_interactive:
        try:
            sec = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
            sec.SecKeychainSetUserInteractionAllowed.argtypes = [ctypes.c_bool]
            sec.SecKeychainSetUserInteractionAllowed.restype = ctypes.c_int32
            if sec.SecKeychainSetUserInteractionAllowed(False) != 0:
                return None, 'keychain_interaction_required'
            pw_len = ctypes.c_uint32(0)
            pw_ptr = ctypes.c_void_p(0)
            svc_b = service.encode('utf-8')
            acct_b = account.encode('utf-8')
            rc = sec.SecKeychainFindGenericPassword(
                None,
                len(svc_b),
                svc_b,
                len(acct_b),
                acct_b,
                ctypes.byref(pw_len),
                ctypes.byref(pw_ptr),
                None,
            )
            if rc == 0 and pw_ptr.value:
                try:
                    data = ctypes.string_at(pw_ptr.value, pw_len.value)
                finally:
                    sec.SecKeychainItemFreeContent(None, pw_ptr)
                return data, None
            if rc in (-25308, -25293):
                return None, 'keychain_interaction_required'
            if rc == -25300:
                return None, 'browser_not_found'
            return None, 'permission_denied'
        except Exception:
            return None, 'permission_denied'

    try:
        proc = subprocess.run(
            ['security', 'find-generic-password', '-w', '-a', account, '-s', service],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=25,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, 'permission_denied'
    except Exception:
        return None, 'permission_denied'

    if proc.returncode != 0:
        err = proc.stderr.decode('utf-8', errors='ignore').lower()
        if 'could not be found' in err:
            return None, 'browser_not_found'
        return None, 'permission_denied'
    return proc.stdout.rstrip(b'\r\n'), None


def extract_mac_chromium(
    browser: str,
    profile: str | None,
    hosts: list[str],
    non_interactive: bool,
    session_names: set[str] | None = None,
    all_profiles: bool = False,
) -> tuple[list[dict], str | None]:
    try:
        from yt_dlp.cookies import (
            MacChromeCookieDecryptor,
            _decrypt_aes_cbc_multi,
            _open_database_copy,
            _get_column_names,
            _YDLLogger,
        )
    except Exception:
        emit_error('unavailable', '缺少本机依赖 yt-dlp，请先运行 npm run deps:install。')

    cfg = MAC_CHROMIUM_CONFIG[browser]
    bdir = os.path.join(mac_app_support(), cfg['dir'])
    profiles, _ = chromium_profiles(bdir, cfg['supports_profiles'])
    if not profiles:
        emit_error('browser_not_found', f'本机未找到 {BROWSER_LABELS[browser]} 浏览器数据目录。')

    if profile is not None:
        if not safe_profile_name(profile):
            emit_error('invalid_options', '浏览器配置名称无效。')
        selected = [p for p in profiles if p[0] == profile]
        if not selected:
            available = ', '.join(p[0] for p in profiles)
            emit_error(
                'browser_not_found',
                f'{BROWSER_LABELS[browser]} 中未找到配置「{profile}」（可用：{available}）。',
            )
    else:
        selected = profiles

    password, err = mac_keychain_password(cfg['service'], cfg['account'], non_interactive)
    if err == 'keychain_interaction_required':
        emit_error(
            'keychain_interaction_required',
            f'读取 {BROWSER_LABELS[browser]} 登录态需要 macOS 钥匙串授权，请运行 fetchy auth import --from {browser} 并在系统弹窗中点「始终允许」。',
        )
    if err == 'browser_not_found':
        emit_error('browser_not_found', f'本机钥匙串中未找到 {BROWSER_LABELS[browser]} 加密密钥。')
    if err or password is None:
        emit_error(
            'permission_denied',
            f'无法读取 {BROWSER_LABELS[browser]} 的登录信息（需要钥匙串授权）。',
        )

    v10_key = MacChromeCookieDecryptor.derive_key(password)
    logger = _YDLLogger()
    now = time.time()
    # Chromium epochs start 1601-01-01 in microseconds.
    EPOCH_DELTA = 11644473600

    fallback: tuple[list[dict], str | None] | None = None
    # Group hosts by shared base domain (e.g. api.bilibili.com + www.bilibili.com -> bilibili.com)
    # so parent and sibling subdomain cookies for one site always come from the same profile.
    host_groups: dict[str, list[str]] = {}
    for h in sorted(hosts, key=len):
        parts = h.lstrip('.').split('.')
        base = '.'.join(parts[-2:]) if len(parts) >= 2 else h
        root_host = next((k for k in host_groups if h == k or h.endswith('.' + k)), base)
        host_groups.setdefault(root_host, []).append(h)
    merged_by_group: dict[str, tuple[bool, list[dict]]] = {}
    used_profiles: list[str] = []
    for prof_name, db_path, _ in selected:
        rows: list[dict] = []
        with tempfile.TemporaryDirectory(prefix='fetchy-cookies-') as tmpdir:
            cursor = None
            try:
                cursor = _open_database_copy(db_path, tmpdir)
                meta_row = cursor.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
                meta_version = int(meta_row[0]) if meta_row else 0
                hash_prefix = meta_version >= 24

                cursor.connection.text_factory = bytes
                cols = _get_column_names(cursor, 'cookies')
                secure_col = 'is_secure' if 'is_secure' in cols else 'secure'
                httponly_col = 'is_httponly' if 'is_httponly' in cols else ('httponly' if 'httponly' in cols else '0')
                cursor.execute(
                    f'SELECT host_key, name, value, encrypted_value, path, expires_utc, {secure_col}, {httponly_col} FROM cookies'
                )
                for host_b, name_b, val_b, enc_b, path_b, expires_utc, is_secure, is_httponly in cursor.fetchall():
                    domain = host_b.decode('utf-8', errors='ignore') if isinstance(host_b, bytes) else str(host_b or '')
                    if not any(matches_host(h, domain) for h in hosts):
                        continue
                    expires = 0.0
                    if expires_utc:
                        expires = (expires_utc / 1_000_000) - EPOCH_DELTA
                        if expires <= now:
                            continue
                    name = name_b.decode('utf-8', errors='ignore') if isinstance(name_b, bytes) else str(name_b or '')
                    cpath = path_b.decode('utf-8', errors='ignore') if isinstance(path_b, bytes) else str(path_b or '/')
                    plain = val_b.decode('utf-8', errors='ignore') if isinstance(val_b, bytes) else str(val_b or '')
                    if not plain and enc_b:
                        if isinstance(enc_b, memoryview):
                            enc_b = bytes(enc_b)
                        if enc_b[:3] == b'v10':
                            decrypted = _decrypt_aes_cbc_multi(
                                enc_b[3:], (v10_key,), logger, hash_prefix=hash_prefix
                            )
                            if decrypted is None:
                                continue
                            plain = decrypted
                        else:
                            plain = enc_b.decode('utf-8', errors='ignore')
                    if not name:
                        continue
                    rows.append(
                        {
                            'name': name,
                            'value': plain,
                            'domain': domain,
                            'path': cpath or '/',
                            'secure': bool(is_secure),
                            'httpOnly': bool(is_httponly),
                            'expires': float(expires) if expires > 0 else 0,
                        }
                    )
            except sqlite3.Error:
                continue
            finally:
                if cursor is not None:
                    try:
                        cursor.connection.close()
                    except Exception:
                        pass
        if profile is not None:
            return rows, prof_name
        if all_profiles:
            if rows:
                used_profiles.append(prof_name)
                for group_root, group_hosts in host_groups.items():
                    group_rows = [
                        r for r in rows if any(matches_host(h, r['domain']) for h in group_hosts)
                    ]
                    if not group_rows:
                        continue
                    has_session = bool(
                        session_names
                        and any(r['name'] in session_names and r['value'] for r in group_rows)
                    )
                    existing = merged_by_group.get(group_root)
                    if existing is None or (has_session and not existing[0]):
                        merged_by_group[group_root] = (has_session, group_rows)
            continue
        if rows:
            if not session_names or any(r['name'] in session_names and r['value'] for r in rows):
                return rows, prof_name
            if fallback is None:
                fallback = (rows, prof_name)
    if all_profiles:
        seen: set[tuple[str, str, str]] = set()
        merged: list[dict] = []
        for _, host_rows in merged_by_group.values():
            for r in host_rows:
                key = (r['domain'], r['name'], r['path'])
                if key not in seen:
                    seen.add(key)
                    merged.append(r)
        return merged, ','.join(used_profiles) if used_profiles else selected[0][0]
    return fallback if fallback is not None else ([], selected[0][0])


def main() -> None:
    args = sys.argv[1:]
    if args == ['--list-browsers']:
        sys.stdout.write(json.dumps({'ok': True, 'browsers': list_browsers()}))
        return

    non_interactive = False
    all_profiles = False
    session_names: set[str] = set()
    positional: list[str] = []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == '--non-interactive':
            non_interactive = True
        elif arg == '--all-profiles':
            all_profiles = True
        elif arg == '--session-names' and i + 1 < len(args):
            i += 1
            session_names.update(n.strip() for n in args[i].split(',') if n.strip())
        else:
            positional.append(arg)
        i += 1

    if len(positional) != 2:
        emit_error('invalid_options', '需要提供浏览器名称与站点域名。')

    browser, profile = parse_browser_spec(positional[0])
    hosts = [h.strip().lower() for h in positional[1].split(',') if h.strip()]
    if browser not in SUPPORTED or not hosts:
        emit_error('invalid_options', '不支持的浏览器或域名。')

    if sys.platform == 'darwin' and browser in MAC_CHROMIUM_CONFIG:
        rows, used_profile = extract_mac_chromium(browser, profile, hosts, non_interactive, session_names or None, all_profiles)
        sys.stdout.write(json.dumps({'ok': True, 'browser': browser, 'profile': used_profile, 'cookies': rows}))
        return

    if browser not in STANDARD_YT_DLP_BROWSERS:
        emit_error('browser_not_found', f'当前系统暂不支持直接读取 {BROWSER_LABELS.get(browser, browser)}。')

    try:
        from yt_dlp.cookies import extract_cookies_from_browser
    except Exception:
        emit_error('unavailable', '缺少本机依赖 yt-dlp，请先运行 npm run deps:install。')

    if profile is not None and not safe_profile_name(profile):
        emit_error('invalid_options', '浏览器配置名称无效。')

    try:
        jar = extract_cookies_from_browser(browser, profile=profile)
    except PermissionError:
        if browser == 'safari':
            emit_error(
                'permission_denied',
                '无法读取 Safari Cookie：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许终端或 Fetchy。',
            )
        emit_error('permission_denied', f'系统拒绝读取 {BROWSER_LABELS[browser]} 的登录信息。')
    except FileNotFoundError:
        emit_error('browser_not_found', f'本机未找到 {BROWSER_LABELS[browser]} 浏览器数据目录。')
    except Exception as exc:
        text = str(exc).lower()
        if 'operation not permitted' in text or 'permission' in text or 'keychain' in text:
            if browser == 'safari':
                emit_error(
                    'permission_denied',
                    '无法读取 Safari Cookie：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许终端或 Fetchy。',
                )
            emit_error('permission_denied', f'无法读取 {BROWSER_LABELS[browser]} 的登录信息（需要钥匙串或磁盘访问授权）。')
        if 'could not find' in text or 'no such file' in text:
            emit_error('browser_not_found', f'本机未找到 {BROWSER_LABELS[browser]} 浏览器配置。')
        emit_error('unavailable', f'无法从 {BROWSER_LABELS[browser]} 读取登录信息。')

    now = time.time()
    rows = []
    for cookie in jar:
        domain = cookie.domain or ''
        if not any(matches_host(h, domain) for h in hosts):
            continue
        expires = cookie.expires or 0
        if expires and expires <= now:
            continue
        http_only = bool(
            cookie._rest.get('HttpOnly')
            or cookie._rest.get('httponly')
            or 'HttpOnly' in cookie._rest
            or 'httponly' in cookie._rest
        )
        rows.append(
            {
                'name': str(cookie.name or ''),
                'value': str(cookie.value or ''),
                'domain': domain,
                'path': str(cookie.path or '/'),
                'secure': bool(cookie.secure),
                'httpOnly': http_only,
                'expires': float(expires) if expires else 0,
            }
        )
    sys.stdout.write(json.dumps({'ok': True, 'browser': browser, 'profile': profile, 'cookies': rows}))


if __name__ == '__main__':
    main()
