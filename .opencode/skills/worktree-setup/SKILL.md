---
name: worktree-setup
description: Use immediately after creating a Quickspense worktree, or when a Quickspense worktree has an empty local D1 database or missing development settings.
---

# Worktree Setup (Quickspense)

After `using-git-worktrees` creates the worktree and installs dependencies,
follow **New worktree database setup** in `AGENTS.md` from the new worktree
root. Start with fresh `.wrangler/` state. Both local Workers share the new
worktree's state, so copying or symlinking another checkout's state would
bring in data that doesn't belong to this branch.

For local features that need additional development secrets, copy the relevant
`apps/web/.dev.vars` or `apps/worker/.dev.vars` from the main checkout on the
same machine if the destination is missing and copying is authorized. Never
overwrite existing settings or commit secret files.

If setup is retried on an existing worktree, keep its local state and rerun
the migration and seed commands in place. If `SEED_TEST_PASSWORD` is
missing, report that seeding is blocked until a test password is available.
