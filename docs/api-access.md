# Web API access control

Who can see what through the web API (`src/bin/webapi.ts`, routes under `src/api/routes`).

## Identity

- **Anonymous**: no `Authorization` header, or a token that does not verify.
- **Logged in**: `Authorization: Bearer <token>`, resolved by the `preHandler` hook in
  `src/api/plugins/authManager.ts` into `request.userAccount`. There are no cookies or sessions.
- An invalid or expired token **fails open**. It is never rejected; the request is treated as
  anonymous.
- **Tokens never expire** (`expiresAt` is never set). Revoking access means deleting the
  account's `app_account_token` rows; changing its privileges alone leaves the token valid.

## Privileges

`AccountPrivileges` (`src/entity/AppAccount.ts`) is a bitmask in the `app_account.privileges`
column, default `0`. Each flag unlocks exactly one axis:

| Flag | Bit | Meaning |
|---|---|---|
| SuperAdmin | `0x0001` | **The operator.** Passes every check, including the ones below. |
| Overseer | `0x0400` | **Depth.** Data which was public, beyond the age windows everyone else gets. |
| DataHoarder | `0x0800` | **Privacy-piercing.** Maps and profiles regardless of their owner's privacy preferences. |

- **One predicate.** Every check goes through `hasPrivilege()` (`src/entity/AppAccount.ts`),
  directly or via `accessManager.isAuthorized` / `isAuthorizedAny`. SuperAdmin is handled there
  and nowhere else.
- **Correlating identities belongs to no role.** Battle.net account linkage and roster inference
  de-anonymise players, so `BnetAccountLinkPrivileges` and `MatchTrackingPrivileges` are empty
  and only SuperAdmin passes. Adding a flag to either constant opens it to that role.
- **Retired bits**: `0x0002`, `0x0004`, `0x0008` (Admin, SuperModerator, Moderator) - do not
  reuse. `0x0002` meant Overseer before 2026-01; `migrations/2026-10-02.sql` audits and clears them.
- **Assignment:** no endpoint, CLI or task sets privileges; only a direct DB edit does, e.g.
  `UPDATE app_account SET privileges = privileges | 0x0800 WHERE id = …`.

## Capabilities

A dash (–) means the same as logged in: the privilege adds nothing there.

| Capability | Anonymous | Logged in | Overseer | DataHoarder | SuperAdmin |
|---|---|---|---|---|---|
| Map `details`, `versions`, `dependencies` | **401** | author's privacy settings | – | **always** | always |
| Map download hashes (`headerHash`, `archiveHash`) | author's privacy settings | author's privacy settings | – | **always** | always |
| Profile `summary`, `most-played`, `matches`, `map-reviews`, `/lobbies/history?profileHandle=` | profile privacy + rules | same; own profile always | – | **always** | always |
| `/maps?showPrivate=true` | only with `authorHandle` (author allows private listing) or `archiveHash` | same | – | **any** | any |
| `bnetAccountId` field on profiles; `?bnetAccountId=` filter | omitted / 403 | omitted / 403 | – | – | **yes** |
| `…/matches/:date/participants`, `/lobbies/…/match/candidates`, `/maps/…/match-history?date=` | 403 | 403 | – | – | **yes** |
| Match history reach (`/profiles/…/matches`, `/maps/…/match-history`) | 30 days | 45 days | **unlimited** | – | unlimited |
| Lobby reach (`/lobbies/history`, `/lobbies/:r/:b/:rec`, `…/match`) | 45 days | 90 days | **unlimited** | – | unlimited |
| Join trails: `/lobbies/active` `includeSlotsJoinInfo`, `includeJoinHistory`, `recentlyClosedThreshold`; `/lobbies/history` `includeSlotsJoinInfo` | 403 | 403 | **yes** | – | yes |
| Page size cap (`?limit=`) | 100 (player-base 300) | 100 (player-base 500) | – | – | **10000** |
| Rate limit | 100 / 40 s per IP | same | same | same | same |

The reach limits live in `MatchHistoryMaxAgeDays` and `LobbyMaxAgeDays` in
`src/api/plugins/accessManager.ts`. A row older than the limit is filtered out of lists; a single
lobby or match older than the limit returns 403.

`/lobbies/history` applies the lobby limit to `created_at` exactly. Lobby ids don't follow creation order, so
it bounds the id by the exact `MIN(id)` inside the window (via `created_at_idx`, cached for an hour) and
then filters on `created_at` itself. The index comes from `migrations/2026-10-02-lobby.sql`.

The rate limit cannot vary by account: fastify-rate-limit runs at `onRequest`, before the auth
`preHandler`, and is keyed per IP. Raise `STARC_WEBAPI_RATE_LIMIT_MAX` or whitelist an IP instead.

## How map and profile access is decided

Both `isMapAccessGranted` and `isProfileAccessGranted` check in this order; the first match wins:

1. **DataHoarder** (or SuperAdmin): granted.
2. **Own content**: granted if the requester's Battle.net account owns the map author's profile,
   or the profile itself, through a verified link.
3. **Config rule**: `data/config/api-access.json` (schema in `schema/api-access.schema.json`).
   - The first rule whose `value` list contains the profile handle decides: `allow` or `deny`.
   - A rule without `value` never matches.
   - The file is read once, at startup.
   - For maps, the handle checked is the author's profile.
4. **Privacy preferences** of the owning account (`BnAccountSettings`, edited via
   `/account/settings`). Unset values fall back to these defaults:

| Preference | Default | Effect when false |
|---|---|---|
| `profilePrivate` | false | (when true) profile details and map lists denied |
| `mapPubDownload` | true¹ | public map download hashes withheld |
| `mapPrivDownload` | false¹ | private map / private revision download hashes withheld |
| `mapPrivDetails` | false | private map details denied |
| `mapPrivListed` | false | private maps not listed under the author |

¹ For map checks, an unset download preference is forced to `false` if the author was online
within the last 4 years.

## Known gaps

- **`/maps/…/match-history` still exposes rosters of unlisted games** within its window. An exact
  `?date=` is gated, but paging through date-ordered rows and grouping identical timestamps
  reconstructs the same.
- **Download hashes, once obtained, stay usable.** `/depot/` serves by hash and skips auth
  entirely, so revoking a privilege does not revoke hashes already harvested.
- **`/lobbies/active` never returns slot profiles.** `includeSlotsProfile` is forced off for
  every request (TODO at the site).
