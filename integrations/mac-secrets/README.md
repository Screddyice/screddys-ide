# Mac Keychain secrets

Helpers so Screddy's IDE can enter the Mac administrator password when a prompt truly needs it, and can read logins from 1Password.

**No secret values belong in this folder, in git, or in logs.** Passwords live in the login Keychain as generic passwords:

| Key                    | Keychain service                   | Account   |
| ---------------------- | ---------------------------------- | --------- |
| `admin-password`       | `screddys-ide.admin-password`      | `screddy` |
| `1password-password`   | `screddys-ide.1password-password`  | `screddy` |

## Install

```sh
integrations/mac-secrets/install.sh
```

That copies the helpers to `$T3CODE_HOME/bin` (default `~/.screddys-ide/bin`), writes a `secret-env.sh` that sets `SUDO_ASKPASS`, and sources it from `screddy-service-env` so IDE agents see it. It never asks for a password.

Store each value once, from a hidden prompt or stdin (never as a flag):

```sh
~/.screddys-ide/bin/screddy-secret put admin-password
~/.screddys-ide/bin/screddy-secret put 1password-password
~/.screddys-ide/bin/screddy-secret exists admin-password
```

The first use may show a Keychain dialog. Choose **Always Allow** for the helper. macOS may also ask for Accessibility permission before `type-secure` can type into a window.

## What agents should do

- For a command that truly needs administrator access, run it with `sudo -A` (for example `sudo -A installer …`). `SUDO_ASKPASS` points at `screddy-askpass`, which reads the Keychain entry, logs `admin password used for <command>`, and texts you a plain iMessage through the bridge `/notify` route.
- For a System Settings, installer, or SecurityAgent password dialog that Cua Driver (or another computer-use path) has focused, run `screddy-secret type-secure --kind admin --submit`. It types only when the frontmost window is a recognized macOS authorization prompt.
- For a 1Password unlock screen, `screddy-secret type-secure --kind 1password --submit`.
- To fetch a saved login: `screddy-secret get-login "the item name"`. Prefer `--title-only` when you only need to confirm that the vault is reachable. The helper will not print a password in `--title-only` mode.

## 1Password CLI

Prefer the official `op` CLI with 1Password 8's desktop-app integration (Settings → Developer → Integrate with 1Password CLI). If the CLI is not signed in, `get-login` explains what is missing. `op signin` without app integration also needs the account Secret Key; the Keychain entry is the account password only.

Passkeys cannot be exported by the CLI. Once the 1Password app is unlocked, its browser extension or the app itself should handle passkey prompts.

## Logging and texts

Each use appends a single line to `$T3CODE_HOME/logs/secret-usage.log` in the form `admin password used for <command or dialog>` (or the 1Password equivalent). The matching iMessage is plain language, with no paths, IDs, or secret values. Password-use texts are marked urgent so they are not held in quiet hours.
