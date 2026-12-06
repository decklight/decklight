# Security policy

Decklight runs a local server that writes files and starts programs on your
machine, so a security problem in it matters. Please report one privately,
never as a public issue.

## Reporting a vulnerability

Use the repository's private report form: the **Security** tab, then
**Report a vulnerability**
([direct link](https://github.com/decklight/decklight/security/advisories/new)).
Only the maintainers see it.

A good report has:

- the decklight version (`decklight version`), your OS and browser;
- what an attacker needs: a deck you open, a page in another tab, a clone, a
  network position;
- the steps to reproduce it, or a small deck or page that does;
- what happens, and what you expected the boundary to be.

If you are not sure it is a security problem, report it privately anyway.

## What to expect

- An acknowledgement within 3 working days.
- A first assessment (confirmed, needs more, or not a vulnerability) within
  10 working days.
- For a confirmed problem, a fix developed in a private fork, a release, and
  a published advisory that credits you unless you ask not to be named.

## Supported versions

Fixes go into the latest minor release only. Upgrade to it to get them.

| Version | Supported |
|---|---|
| latest `0.x` minor | yes |
| anything older | no |

## Threat model, in short

- **The local servers.** The deck server, and the voice and lip-sync bridges
  it starts, listen on this machine and are meant to answer the deck page
  they serve, and nothing else: not another site open in the browser, not a
  plugin's sandboxed frame. A way for another page to read, change or run
  anything through them is in scope. SPEC `PRESENTING_MODES` and
  `PRESENTING_EDITING` describe what each mode serves.
- **Opening a deck you did not write.** Write mode asks before it runs a
  deck's own code. `--no-trust` promises that the deck's code does not run,
  that nothing is written, and that no program is started (SPEC
  `PRESENTING_MODES`, MARKETPLACE.md `NO_TRUST`). A deck that gets past
  either of these is in scope.
- **Plugins.** Presenter plugins run sandboxed (MARKETPLACE.md
  `NO_TRUST#PLUGINS`). A plugin that reaches past its sandbox is in scope.
- **Out of scope.** What a deck does once you chose to trust it, what a
  coding agent you started does with the access you gave it, and anything
  that needs an attacker who already runs code as your user.
