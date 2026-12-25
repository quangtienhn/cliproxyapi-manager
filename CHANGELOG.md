# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Google Gemini (Antigravity) account connection.** The Gemini provider is no longer deferred: the GUI option is selectable and the Start Authentication Flow action runs the real Core v8 browser flow (`POST /v8/management/oauth/auth-url?provider=antigravity`, status polling, session cancel). Core owns the Google authorization URL, PKCE/state handling, callback exchange and credential persistence; the Manager only starts/polls/cancels the session and never sees tokens. A paste-back callback submission (`POST /api/oauth/callback` → Core `POST /v8/management/oauth/callback`) supports browsers on other machines, where Core's `localhost:51121` redirect cannot reach the TX3 listener. See `docs/GEMINI-ANTIGRAVITY-OAUTH.md`.

## [1.0.3] - 2026-12-24

Deployed and verified on TX3 (Debian 12 ARM64) and HAOS production. The application code and runtime bundle were unchanged for the CLIProxyAPI v8.1.36 core upgrade; this release records that compatibility verification and the TX3 build/deploy/rollback runbook.

### Compatibility — CLIProxyAPI v8.1.36 on TX3

- Verified the existing Pause/Resume v8 Management API route (`PATCH /v8/management/credentials/status`) remains available in v8.1.36; no Manager code change was required and the installed Manager was not restarted or replaced.
- Verified live read-only Manager dependencies: 34 models, three registered auth entries (Antigravity, Codex, xAI), Management API authentication, loopback-only remote-management policy, and Manager `/api/health` HTTP 200.
- Documented exact source build, checksum/architecture gates, isolated ARM64 staging, verified backup/rollback, and the operator-controlled HAOS update procedure in [docs/TX3-CLIPROXYAPI-8.1.36-UPGRADE.md](docs/TX3-CLIPROXYAPI-8.1.36-UPGRADE.md).
- No credential rotation or HAOS runtime change was included; the credential-exposure incident remains DEFERRED.

### Fixed

- **SSH tunnel could not work in v1.0.0.** The generated `authorized_keys` line contained `no-port-forwarding`, which disables `permitopen` and rejects every local forward. The option has been removed; `permitopen="127.0.0.1:8320"` now works.
- **Legitimate keys were overwritten.** Installing a tunnel key now appends to `authorized_keys` and preserves unrelated administrator and third-party keys.
- **Existing installations were never migrated.** `install.sh` and `update.sh` now rewrite v1.0.0 tunnel keys in place, with a timestamped backup and an idempotent second run.
- **Wildcard bind could survive an upgrade.** `manager.env` is rewritten to `HOST=127.0.0.1` during install, update, and restore.
- **Remote forwarding was not fully blocked.** A per-user `Match` block now sets `AllowTcpForwarding local`, `AllowStreamLocalForwarding no`, `PermitListen none`, and `PermitOpen 127.0.0.1:8320`. Key options alone were insufficient.
- **Unhealthy updates reported success.** `update.sh` now exits non-zero, restores the pre-update application tree, restarts the service, and re-checks health.
- **Failed updates changed SSH access.** Key and sshd migrations now run only after the new version is healthy.
- **`sync_secret.js` was called without arguments**, so `CLIPROXYAPI_MANAGEMENT_KEY` could not be synchronized. Correct config and env paths are now passed.
- **HAOS host key pinning was permissive.** A dedicated `hostkey.mjs` validates key type, encoding, host, and port; invalid input fails closed.
- **The add-on could downgrade host keys.** `UpdateHostKeys=no` and `VerifyHostKeyDNS=no` are now set.
- **The add-on still contained private deployment fallback options.** They were removed.
- Gemini/Antigravity account deletion accepts legitimate email filename characters (`@`, `+`) while retaining strict path and credential-file validation.
- Delete returns distinct validation, not-found, and filesystem errors; invalid targets do not trigger backups.
- Pause/Resume now reads the authoritative top-level `disabled` field written by CLIProxyAPI v8, instead of preferring a stale `metadata.disabled` value.
- Production deployment note: CLIProxyAPI must listen on `127.0.0.1:8317` when `management.allow-remote` is `false`; TX3 configuration was aligned accordingly.

### Added

- `server-installer/lib/sshd_policy.sh` for safe, validated, reload-only per-user SSH policy management.
- `account-manager/` application source and [NOTICE.md](account-manager/NOTICE.md) preserving the original author and MIT attribution.
- `repository.yaml`, add-on translations, and original 256×256 / 512×512 icon assets.
- `docs/` covering installation, operations, architecture, upgrading, troubleshooting, the add-on, and the release process.
- Public contribution, security, code-of-conduct, issue, and pull-request material.
- Regression suites for key migration, sshd policy, update rollback, v1.0.0→v1.0.1 migration, host-key parsing, and real-service loopback binding.
- Real OpenSSH end-to-end forwarding tests (20 checks) and real Account Manager socket tests (16 checks).
- Per-account Pause / Resume through the CLIProxyAPI v8 Management API; paused credentials are disabled natively without deleting token files.
- Account dashboard status badges and Active / Paused counters.
- Repository hygiene tests covering icon dimensions, add-on metadata, version consistency, documentation links, and private-data markers.

### Changed

- Embedded Account Manager bundle is runtime-only (`src/`, `public/`, package metadata, LICENSE), updated to bundle v1.0.3 with matching internal package metadata, with a new SHA-256 checksum.
- Application source is now included under `account-manager/` so the repository reflects the exact version running in production. Version strings in `package.json` and `package-lock.json` are aligned to 1.0.3.
- Installer and updater now select and verify the v1.0.3 runtime bundle; backup metadata records the matching version.
- Diagnostics now detect wildcard binds, legacy `no-port-forwarding` keys, and a missing sshd policy, with remediation hints.
- Backup includes the tunnel `authorized_keys` and managed sshd policy for disaster-recovery reference.
- `uninstall.sh --purge-data` removes the managed tunnel key and sshd policy; default uninstall preserves SSH access and all data.
- systemd unit hardening was extended and the unit description no longer says "LAN".

### Security

- Account Manager remains loopback-only by invariant.
- CLIProxyAPI management stays loopback-only with `management.allow-remote: false`.
- No firewall changes and no WAN ports are introduced.

### Migration notes

- v1.0.0 installations are migrated automatically by `cliproxy-manager update` or by re-running `install.sh`.
- The migration is idempotent and preserves unrelated keys byte-for-byte.
- See [docs/UPGRADING.md](docs/UPGRADING.md).

## [1.0.0] - 2026-11-11

### Added

- Automated installer for Debian 12/13 and Ubuntu LTS on AMD64 and ARM64.
- Unified `cliproxy-manager` CLI: `install`, `check`, `check-update`, `update`, `backup`, `restore`, `diagnostics`, `uninstall`.
- Home Assistant OS tunnel add-on with dynamic Ingress HTML/JS rewriting.
- Restricted SSH tunnel provisioning with `permitopen` and `command="/bin/false"`.
- Snapshot, rollback, and checksum-verified backup/restore workflows.
- Unit and integration test suites and a GitHub Actions workflow.

### Known issues

- `no-port-forwarding` in the generated key disables the tunnel (fixed in 1.0.1).
- Remote forwarding was only partially restricted (fixed in 1.0.1).
- `update.sh` did not fail on an unhealthy service (fixed in 1.0.1).

[1.0.3]: https://github.com/quangtienhn/cliproxyapi-manager/compare/v1.0.0...v1.0.3
[1.0.1]: https://github.com/quangtienhn/cliproxyapi-manager/compare/v1.0.0...v1.0.3
[1.0.0]: https://github.com/quangtienhn/cliproxyapi-manager/releases/tag/v1.0.0
