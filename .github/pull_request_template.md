## Summary

<!-- What changes, and why. -->

## Testing

<!-- What you ran, and what you verified manually. -->

- [ ] `bun run typecheck`
- [ ] `bun run lint`
- [ ] `bun run test`
- [ ] `bun run dashboard:build` (if `apps/dashboard` changed)

## Checklist

- [ ] Modules stay toggleable; enablement lives in `GuildModule` only.
- [ ] Components V2 cards from `@lumi/ui`; no embeds.
- [ ] Documentation under `docs/` or `agents/` updated for contract changes.
- [ ] No new runtime dependency without a reason in the description.
