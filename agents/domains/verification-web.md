# Web verification

Module: `modules/security/verification/` (`verification`).
External dashboard route (`lumi-dashboard`): `/verify/[token]/` (submits to the bot's RPC verification endpoint).

## Flow

1. `guildMemberAdd` runs the normal verification checks. `mode: "web"` follows
   the same pending-role and Redis pending-entry path as `mode: "emoji"`.
2. The module generates a token with 32 cryptographically random bytes encoded
   as base64url, hashes it with SHA-256 hex, and stores a `VerificationToken`
   row (`guildId`, `userId`, `tokenHash`, `expiresAt`). The raw token is never
   stored or logged.
3. The member receives a Components V2 card with a Link button pointing at
   `${webBaseUrl}/verify/${token}`. Unlike emoji mode, the card is delivered
   to the member's DMs only (never posted to a guild channel, because the
   link is a bearer credential).
4. `/verification send` issues the same web token/card for web mode.
5. When the member leaves, the module clears the Redis pending entry. Expired
   Redis pending entries continue to be handled by `verification-sweep`.
6. `verification-token-cleanup` runs hourly and deletes `VerificationToken` rows
   whose `expiresAt` is in the past.

The bot RPC serves web verification. The dashboard renders what the bot returns
and proxies the submit; it never reads the token table and never grants a role.

## Config and environment

`webBaseUrl` is a module config field. It must be an absolute `http://` or
`https://` URL; trailing slashes are removed when building the link. When the
field is empty or absent, the module falls back to the `WEB_BASE_URL`
environment variable.

If neither source yields a valid URL, or if the database token insert fails or
the Prisma client is unavailable, the module logs an error, posts an alert card
to the configured security log channel (when available), and returns without
falling back to an emoji verification card.

## Token contract

Table: `VerificationToken` (`packages/db/prisma/schema.prisma`).

| Column      | Contract                                                            |
| ----------- | ------------------------------------------------------------------- |
| `guildId`   | Guild that issued the challenge.                                    |
| `userId`    | Member who must verify.                                             |
| `tokenHash` | SHA-256 hex of the raw URL-safe token (`@unique`).                  |
| `expiresAt` | `createdAt + timeoutMinutes`; after this the token is dead.         |
| `usedAt`    | Set by the bot RPC on first successful completion; non-null = dead. |

Dashboard responsibilities for `/verify/[token]`:

1. Rate-limit page loads and submissions per client IP before touching Redis or
   the bot.
2. Call the bot's renderer route with the raw token; the bot hashes it and
   enforces `usedAt` and `expiresAt`.
3. Render the captcha question the bot issues.
4. Submit the nonce and answer to the bot's complete route.

The bot hashes the token, consumes the captcha once, grants `verifiedRoleId`,
removes `pendingRoleId`, marks `usedAt`, clears the pending Redis entry, and
writes the audit record.

Token helper functions live in `modules/security/verification/token.ts` and are
unit-tested without Discord or the database.

## Security notes

- Use `randomBytes(32)`, never math/random or Discord IDs, for token material.
- Only the SHA-256 hash is persisted. Do not log, echo, or store raw tokens.
- Treat the link as a bearer credential: anyone with it can complete the
  challenge until it expires or is used.
- Enforce expiry and one-time use on the server side (`expiresAt`, `usedAt`);
  never rely on the card text or client-side checks.
- Dashboard rate-limit counters use the `lumi:dashboard:` namespace; the bot's
  verification captcha uses the security cache namespace. Both expire
  automatically, and the captcha answer is never sent to the browser.
- The cleanup task removes expired rows. It does not remove unexpired unused
  rows, so a re-issued prompt can coexist with an older link until that older
  link expires.
