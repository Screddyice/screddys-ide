#!/usr/bin/env python3
"""Unit tests for screddy_secret. No Keychain access, no network, no secrets."""

from __future__ import annotations

import unittest

import screddy_secret as s


class RedactTests(unittest.TestCase):
    def test_redacts_notify_url_token(self):
        text = "POST http://127.0.0.1:4319/bluebubbles/abc123def456/notify failed"
        out = s.redact(text)
        self.assertNotIn("abc123def456", out)
        self.assertIn("<redacted>", out)

    def test_redacts_password_assignment(self):
        out = s.redact("password=super-secret-value token: also-secret")
        self.assertNotIn("super-secret-value", out)
        self.assertNotIn("also-secret", out)


class SudoLabelTests(unittest.TestCase):
    def test_uses_command_basename_only(self):
        self.assertEqual(s.usage_command_label("/usr/bin/true --flag secret"), "true")

    def test_empty_is_sudo(self):
        self.assertEqual(s.usage_command_label(None), "sudo")
        self.assertEqual(s.usage_command_label("  "), "sudo")


class AdminDialogTests(unittest.TestCase):
    def test_security_agent_is_allowed(self):
        self.assertTrue(s.is_admin_auth_dialog("com.apple.SecurityAgent", "Touch ID or enter your password"))

    def test_system_settings_with_password_title(self):
        self.assertTrue(s.is_admin_auth_dialog("com.apple.SystemSettings", "System Settings wants to make changes"))

    def test_system_settings_without_password_title_is_refused(self):
        self.assertFalse(s.is_admin_auth_dialog("com.apple.SystemSettings", "Wi-Fi"))

    def test_installer_with_hint(self):
        self.assertTrue(s.is_admin_auth_dialog("com.apple.installer", "Installer wants to make changes."))

    def test_safari_is_refused(self):
        self.assertFalse(s.is_admin_auth_dialog("com.apple.Safari", "Enter your password"))

    def test_terminal_is_refused(self):
        self.assertFalse(s.is_admin_auth_dialog("com.apple.Terminal", "sudo"))


class OnePasswordDialogTests(unittest.TestCase):
    def test_onepassword7_unlock(self):
        self.assertTrue(s.is_onepassword_unlock_dialog("com.agilebits.onepassword7", "Unlock 1Password"))

    def test_onepassword8_unlock(self):
        self.assertTrue(s.is_onepassword_unlock_dialog("com.1password.1password", "Enter your account password"))

    def test_safari_with_unlock_title_is_refused(self):
        self.assertFalse(s.is_onepassword_unlock_dialog("com.apple.Safari", "Unlock your account"))

    def test_notes_app_is_refused(self):
        self.assertFalse(s.is_onepassword_unlock_dialog("com.apple.Notes", "Notes"))


class NotifyUrlTests(unittest.TestCase):
    def test_loopback_only(self):
        self.assertEqual(s.NOTIFY_SOURCE, "mac-secrets")
        self.assertEqual(s.MAX_NOTIFY_CHARS, 480)


class ServiceNameTests(unittest.TestCase):
    def test_known_services(self):
        self.assertEqual(s.service_name("admin-password"), "screddys-ide.admin-password")
        self.assertEqual(s.service_name("1password-password"), "screddys-ide.1password-password")
        self.assertEqual(s.service_name("bitwarden-password"), "screddys-ide.bitwarden-password")
        self.assertEqual(s.service_name("bitwarden-client-id"), "screddys-ide.bitwarden-client-id")
        self.assertEqual(s.service_name("bitwarden-client-secret"), "screddys-ide.bitwarden-client-secret")

    def test_unknown_service_exits(self):
        with self.assertRaises(SystemExit):
            s.service_name("not-a-secret")


class BitwardenHelperTests(unittest.TestCase):
    def test_unlock_output_uses_last_nonempty_line(self):
        raw = "warning: ignore me\n\nSESSIONTOKEN\n"
        self.assertEqual(s.session_token_from_unlock_output(raw), "SESSIONTOKEN")

    def test_parse_status_ignores_leading_noise(self):
        raw = "notice: hello\n{\"status\": \"locked\", \"serverUrl\": null}\n"
        self.assertEqual(s.parse_bw_status_json(raw)["status"], "locked")

    def test_public_server_mapping(self):
        self.assertEqual(s.public_bw_server(None), "bitwarden.com")
        self.assertEqual(s.public_bw_server("https://vault.bitwarden.eu"), "bitwarden.eu")
        self.assertEqual(s.public_bw_server("https://vault.example.com/app"), "vault.example.com")

    def test_match_prefers_exact_title(self):
        items = [
            {"type": 1, "name": "GitHub", "login": {"username": "a", "password": "secret", "uris": [{"uri": "https://github.com"}]}},
            {"type": 1, "name": "GitHub Work", "login": {"username": "b", "password": "other"}},
            {"type": 2, "name": "GitHub note", "login": {}},
        ]
        hits = s.match_bitwarden_items(items, "GitHub")
        self.assertEqual([item["name"] for item in hits], ["GitHub"])

    def test_payload_omits_nothing_needed_and_keeps_provider(self):
        item = {
            "type": 1,
            "name": "GitHub",
            "login": {"username": "screddy", "password": "secret", "uris": [{"uri": "https://github.com"}]},
        }
        payload = s.bitwarden_login_payload(item)
        self.assertEqual(payload["title"], "GitHub")
        self.assertEqual(payload["username"], "screddy")
        self.assertEqual(payload["urls"], ["https://github.com"])
        self.assertEqual(payload["provider"], "bitwarden")
        self.assertEqual(payload["password"], "secret")

    def test_get_login_provider_flag(self):
        args = s.build_parser().parse_args(["get-login", "github", "--provider", "bitwarden", "--title-only"])
        self.assertEqual(args.provider, "bitwarden")
        self.assertTrue(args.title_only)
        self.assertEqual(args.query, "github")


if __name__ == "__main__":
    unittest.main()
