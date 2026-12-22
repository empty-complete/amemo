# amemo-gate

The helper binary that gives a local [amemo](https://github.com/empty-complete/amemo) a public https address for
cloud chats (Claude, ChatGPT) through Tailscale Funnel, on the person's own Tailscale account. amemo installs it with
`amemo[web]` and runs it only after the person presses «Открыть доступ облачным чатам». It is not meant to be run
by hand.

The binary is built from `gate/main.go` with `tailscale.com/tsnet` (BSD-3-Clause, Copyright (c) 2020 Tailscale Inc
& contributors). The licences of every Go module inside it are in `amemo_gate/THIRD_PARTY_NOTICES.txt`.
Tailscale is a trademark of Tailscale Inc.; amemo is not affiliated with it.
