# New session model picker smoke

Runs the real exported NewSessionScreen in an isolated Chrome page, like
`new-session-start-smoke`. The machine RPC is a fixture; all non-local network
requests are blocked.

```sh
LMC_PLAYWRIGHT_MODULE=/path/to/playwright-core node scripts/new-session-picker-smoke/verify.cjs /path/to/production-export
```

Checks that:

- the picker asks the daemon which CLIs are signed in (`engine-login` /
  `device-status`) and stops offering one reported as signed out, moving the
  draft off it;
- a press inside the popover keeps it open;
- a press on the blank space beside the composer, on the composer input, the
  chip that toggles it, and Escape each close it, and the chip does not reopen
  it on the same press.

`LMC_SMOKE_ONLY=dismiss` skips the sign-in expectations and checks dismissal
alone.
