# Contributing

Thanks for helping. OpenInbox Plus builds on [OpenInbox](https://github.com/sums001/OpenInbox).
Fixes that apply to the original project are best sent there first; this repo picks them up.

## Set up

```bash
npm ci
npm run dev        # web app + Worker on localhost
```

## Before you open a pull request

```bash
npm run typecheck
npm run lint
npm test           # vitest, runs the Worker against a local D1
```

- Keep one change per pull request, with a test when it fixes a bug.
- Don't commit secrets, account IDs or real email addresses. Use `example.com` in tests.
- Say in the description what changed and how you checked it.

## Reporting bugs

Open an issue with the steps to reproduce, what you expected, and what happened.
For security problems, don't open a public issue: use GitHub's private vulnerability reporting
on this repo.
