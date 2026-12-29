---
description: Workspace workflow rules for E-Invitation (auto-commit and push to GitHub)
---

# E-Invitation Workspace Rules

## Git & Deployment Workflow

- **Always commit and push verified changes to GitHub (`main`)** automatically once a task's code edits and checks are complete, without waiting to be asked.
- **Stage only intended code/asset files** — check `git status --short` before staging and never commit:
  - Auto-hydrated local data files (`data/guests.json`, `data/wedding-data.json`, `data/wishes.json`, `data/sheets-config.json`) unless explicitly requested.
  - Temporary files under `scratch/` or local secrets (`.env`).
- **Include the commit hash** in the final reply so the user knows the changes are live on GitHub.
