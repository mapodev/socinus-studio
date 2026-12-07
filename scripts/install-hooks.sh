#!/bin/sh
# Richtet den pre-commit-Hook ein (gilt für den Klon und alle seine Worktrees).
# Ältere Zweige ohne scripts/check-repo.mjs werden nicht blockiert.
hook="$(git rev-parse --git-common-dir)/hooks/pre-commit"
cat > "$hook" <<'HOOK'
#!/bin/sh
if [ -f scripts/check-repo.mjs ]; then node scripts/check-repo.mjs || exit 1; fi
HOOK
chmod +x "$hook"
echo "pre-commit-Hook eingerichtet: $hook"
