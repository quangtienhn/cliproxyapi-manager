# TX3: CLIProxyAPI v8.1.11 → v8.1.36

This page records the verified TX3 deployment and the operator procedure for
building, deploying, rolling back, and later updating HAOS. The Account Manager
architecture is unchanged: Manager remains on `127.0.0.1:8320`, and CLIProxyAPI
remains the separately deployed core on port `8317`.

## Verified versions

| Item | Value |
| --- | --- |
| CLIProxyAPI before | v8.1.11, commit `52532d8f` |
| Previous binary SHA-256 | `8b75a4ec7c9da31215dbc5891dd7cff7c74356c31135a8bc3acc4f429cf6bc0e` |
| CLIProxyAPI after | v8.1.36, commit `49290bdec9e0eb8fb5b0f7c37300e1de2c404daa` |
| Deployed binary SHA-256 | `7a58060265b7d49db7eb5346b22b218eb6a11034fe6d0a44db43239fe2ace409` |
| Official archive SHA-256 | `858af61f047a3f6380f0a3553754799fb53638f185925741cdd4b1eff954e4af` |
| Upstream source archive SHA-256 | `a708fa240021e04155ce18f84e6ea7e80bcbd13933d63fde4b02304a5936e5d2` |
| Architecture | ELF64 little-endian AArch64 (machine 183) |
| Account Manager on TX3 | package metadata `1.0.2`; compatible code hash matches repository `1.0.3`; not changed |
| TX3 backup | `/var/backups/cliproxyapi-upgrade/20261224T003036Z-v8.1.11` |

Production uses the upstream release binary after SHA-256, checksum-list, ELF
architecture, tag/commit, and native loopback staging verification. A source
build from the same tag also passed (different artifact hash; neither binary nor
source was patched). No credential was read into a build, report, or staging
directory.

## Compatibility notes

- Config remains schema version 8. No production config edit was needed.
- `PATCH /v8/management/credentials/status` remains available in v8.1.36, so the
  Account Manager Pause/Resume integration required no code change.
- Live read-only checks returned HTTP 200 for `/v1/models` (34 models), for
  `/v8/management/credentials` with the management key, and for
  `/v8/management/oauth/status`. Three registered auth entries were loaded:
  Antigravity, Codex, and xAI (two enabled).
- Management API stays restricted to loopback (`management.allow-remote: false`).
  The proxy listener on `*:8317` is the existing client-serving architecture and
  is not a reason to enable remote management.
- No production OAuth flow, provider inference, quota-consuming request,
  Function Calling E2E, or MCP E2E was run as part of this binary upgrade.
- API keys, OAuth tokens/auth files, the management key, Gemini Image Adapter
  `.env`, and HAOS client configuration were intentionally left untouched. The
  earlier credential exposure remains **DEFERRED**, not remediated.

## Reproducible ARM64 build

Use the exact upstream tag and a Git-blob-exact LF checkout:

```bash
git clone --branch v8.1.36 --depth 1 https://github.com/router-for-me/CLIProxyAPI.git
cd CLIProxyAPI
git rev-parse HEAD   # 49290bdec9e0eb8fb5b0f7c37300e1de2c404daa
test "$(git show HEAD:internal/translator/claude/openai/responses/testdata/tool_search_disabled/cases.json | git hash-object --stdin)" = "$(git hash-object internal/translator/claude/openai/responses/testdata/tool_search_disabled/cases.json)"
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath \
  -ldflags '-s -w -X main.Version=8.1.36 -X main.Commit=49290bdec -X main.BuildDate=2026-12-24T00:00:00Z' \
  -o cli-proxy-api-linux-arm64 ./cmd/server
```

Expected build version output: `8.1.36`, commit `49290bdec`, ELF machine 183.
Run tests with LF fixtures; Windows `core.autocrlf=true` changes raw JSON
whitespace and breaks the byte-exact golden test for environmental reasons.

## Preflight and staged validation

```bash
# Read-only validation; emits JSON and does not bind a port.
/root/tx3-upgrade-8.1.36-20261223/cli-proxy-api \
  -check-config -config /etc/cliproxyapi/config.yaml

```

The isolated native ARM64 staging run used an empty auth directory, placeholder
keys, `--local-model`, loopback port 18317, and no production OAuth/config content.
It verified health, authentication rejection, model listing, and Management API
access without provider requests or quota use.

Before replacing production, verify the official SHA-256, ELF architecture,
version/commit, and that the service currently runs v8.1.11.

## Backup and deployment

The upgrade is core-binary-only. Do not deploy the Account Manager repository's
embedded bundle as part of this operation. Take a quiesced backup containing the
binary, config, systemd units/drop-ins, auth directory, Manager unit/env, a
per-file SHA-256 manifest, and a rollback script.

```bash
# After taking and verifying the backup, service is stopped for a short window.
install -m 0755 -o root -g root \
  /root/tx3-upgrade-8.1.36-20261223/cli-proxy-api \
  /usr/local/bin/.cliproxyapi.v8.1.36.deploy
mv -f /usr/local/bin/.cliproxyapi.v8.1.36.deploy /usr/local/bin/cliproxyapi
systemctl start cliproxyapi
systemctl show cliproxyapi -p ActiveState,SubState,NRestarts,MainPID
ss -ltnp 'sport = :8317'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8317/healthz
```

Do not touch firewall, SSH, DNS, AdGuard Home, Unbound, unrelated services, or
the HAOS runtime. Runtime auth token refreshes by CLIProxyAPI itself are expected;
the original auth tree remains preserved in the backup.

## Rollback

```bash
sudo /var/backups/cliproxyapi-upgrade/20261224T003036Z-v8.1.11/rollback.sh --verify-only
sudo /var/backups/cliproxyapi-upgrade/20261224T003036Z-v8.1.11/rollback.sh
# Only if an exact auth snapshot is deliberately required:
sudo /var/backups/cliproxyapi-upgrade/20261224T003036Z-v8.1.11/rollback.sh --restore-auth
```

The rollback script validates every payload checksum, restores binary v8.1.11
atomically, restores config/systemd only when their hashes differ, leaves auth
untouched by default, restarts only `cliproxyapi`, and polls `/healthz` and port
`8317`. It never deletes older v8.1.11 backups. Use `--restore-auth` cautiously:
restoring an old OAuth snapshot can discard later runtime token refreshes.

## Updating HAOS later (operator-controlled)

HAOS runtime and client credentials were **not** updated in this deployment. The
Account Manager tunnel is independent of the CLIProxyAPI core binary. When the
operator chooses to update HAOS:

1. Confirm the server-side Account Manager and core health first:
   `curl http://127.0.0.1:8320/api/health` and `curl http://127.0.0.1:8317/healthz`.
2. In Home Assistant: **Settings → Add-ons → Add-on Store → ⋮ → Check for updates**.
3. Update only the **CLIProxyAPI Manager Tunnel** add-on if a newer repository
   release is available; keep `server_host`, `server_port`, `server_user`,
   `remote_host`, `remote_port`, and pinned `host_key` unchanged.
4. Start the add-on and verify the tunnel and Account Manager panel load.
5. No client API-key change is part of this core upgrade; credential rotation
   remains a separate, coordinated operator task.
