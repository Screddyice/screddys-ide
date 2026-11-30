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

    def test_unknown_service_exits(self):
        with self.assertRaises(SystemExit):
            s.service_name("not-a-secret")


if __name__ == "__main__":
    unittest.main()
