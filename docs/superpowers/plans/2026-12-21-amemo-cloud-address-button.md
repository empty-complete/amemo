# One-button public address for cloud chats (plan)

Spec: `2026-12-15-amemo-connections-and-cloud-access-design.md` (evening change item 5, wizard items 4–5), audit gaps
G3, G4, G5. Built on PR #202 (cloud access). PR #206 is left alone.

## Shape

1. **Helper `amemo-gate`** (`gate/`, Go, `tailscale.com/tsnet` v1.106.7). Joins the person's tailnet as node
   `amemo`, keeps its state in `AMEMO_STATE/gate`, serves `ListenFunnel(":443", FunnelOnly())` and proxies only to
   `127.0.0.1:<cloud port>`; refuses the service port 8767 and any non-loopback target. Prints JSON lines:
   `starting`, `needs_sign_in{url}`, `needs_approval{url}` (one consent link from `LocalClient().QueryFeature("funnel")`,
   the same link the Tailscale CLI prints), `ready{address}`, `error{detail}`, `stopped`. Stops on stdin close or a
   signal. `starting` comes again as soon as the permission is there: the address and its certificate can take
   minutes more. A wait that leads nowhere carries a `detail`: two minutes without the permission (the policy covers
   other computers only), a new computer that needs its approval, a minute without Tailscale. While
   the consent page is still offered, the first of them is a guess: the person may not have allowed yet. So the
   screen keeps «Разрешить» and adds «Правила», the policy page of Tailscale.
2. **Shipping.** Reproducible cross-builds (`CGO_ENABLED=0 -trimpath -buildvcs=false -ldflags "-s -w -buildid="`)
   for linux, macOS, Windows × amd64, arm64. Checksums are committed in `amemo/service/gate.sha256.json` and CI
   rebuilds and compares them. A change of `gate/` needs new checksums: the build step of `gate.yml` prints them,
   the check after it stays red until they are in the file. Binaries go into platform wheels of a small package
   `amemo-gate` (one binary each, notices of Go modules inside), plus a `py3-none-any` wheel without a binary.
   `amemo[web]` pins `amemo-gate==<version>` with no marker: pip takes the platform wheel where one fits and the one
   without a binary elsewhere (then only «Свой адрес»). No download at run time. A release uploads amemo-gate, then
   amemo-web, then amemo.
3. **Service** (`amemo/service/gate.py`): finds the binary, refuses it when its SHA-256 differs from the pinned one,
   starts it only from the person-only `POST /cloud-access/start`, stops it on `/stop` and when the person sets an
   own address. The status fills `needs_sign_in` / `needs_approval` / `action_url` / `detail`, stores the address
   when ready and checks it from outside (`/oauth/instance` through the public name; retries for the DNS delay). Any
   failure rolls cloud access back to off and keeps one short reason for the status (G4). So does a wait of 30
   minutes from the press, 15 more while the certificate is being issued: the reason is what the helper named, and
   for its guess about the policy «not finished, press again». After a restart of amemo the helper comes back only if
   the person had switched access on.
4. **Connections rows** ChatGPT, claude.ai, Алиса: real state from cloud access and issued grants (G5).
5. **UI**: one button «Открыть доступ облачным чатам» in Settings → Connections → «Облачные чаты» and in the wizard;
   one sentence about Tailscale and its free account; «Войти» opens the sign-in page; then the address with copy and
   «Подключить чат». The manual address moves under «Свой адрес». Status-bar icon while access is on. ui-review
   scenes for off, sign-in, approval, ready, failure, own address.
6. **Tests** (CI only): fake helper lifecycle, rollback, checksum refusal, person-only guard, connections rows, UI
   states (vitest).

## Owner actions after merge

- PyPI, before the first tag: add a pending trusted publisher (project `amemo-gate`, owner `empty-complete`, repository
  `amemo`, workflow `release.yml`, environment `pypi`). Nothing else: the release creates the project on its first
  upload and the publisher becomes a normal one. Do not upload amemo-gate by hand; PyPI then refuses the pending
  publisher's token on the tag.
- Real Tailscale run: sign in, consent, address answers in claude.ai / ChatGPT — not verifiable from CI.
