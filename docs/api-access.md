# Web API access control

Who can see what through the web API (`src/bin/webapi.ts`, routes under `src/api/routes`).

## Identity

- **Anonymous**: no `Authorization` header, or a token that does not verify.
- **Logged in**: `Authorization: Bearer <token>`, resolved by the `preHandler` hook in
  `src/api/plugins/authManager.ts` into `request.userAccount`. There are no cookies or sessions.
- An invalid or expired token **fails open**. It is never rejected; the request is treated as
  anonymous.

## Privileges

`AccountPrivileges` (`src/entity/AppAccount.ts`) is a bitmask in the `app_account.privileges`
column, default `0`.

| Flag | Bit | Checked? |
|---|---|---|
| SuperAdmin | `0x0001` | yes (pagination, rate limit) |
| Admin | `0x0002` | **never** |
| SuperModerator | `0x0004` | **never** |
| Moderator | `0x0008` | yes |
| Overseer | `0x0400` | yes |
| DataHoarder | `0x0800` | yes |

- **The flags are independent, not a hierarchy.** SuperAdmin does not imply Overseer or
  Moderator, so grant each flag a capability needs. `isAuthorizedAny` exists for checks where
  several flags are equivalent.
- **Moderator and DataHoarder are identical everywhere in the code.** Both are members of
  `BnetAccountLinkPrivileges` and `MatchTrackingPrivileges`, and both bypass privacy in
  `isMapAccessGranted` and `isProfileAccessGranted`.
- **Assignment:** no endpoint, CLI or task sets privileges; only a direct DB edit does, e.g.
  `UPDATE app_account SET privileges = privileges | 0x0800 WHERE id = …`.

## Capabilities

A dash (–) means the same as the column to its left: the privilege adds nothing to logged-in.

| Capability | Anonymous | Logged in | Overseer | Moderator / DataHoarder | SuperAdmin |
|---|---|---|---|---|---|
| Map `details`, `versions`, `dependencies` | **401** | author's privacy settings | – | always | – |
| Map download hashes (`headerHash`, `archiveHash`) | author's privacy settings | author's privacy settings | – | always | – |
| Profile `summary`, `most-played`, `matches`, `map-reviews`, `/lobbies/history?profileHandle=` | profile privacy + rules | same; own profile always | – | always | – |
| `bnetAccountId` field on profiles; `?bnetAccountId=` filter | omitted / 403 | omitted / 403 | omitted / 403 | **yes** | omitted / 403 |
| `…/matches/:date/participants`, `/lobbies/…/match/candidates` | 403 | 403 | 403 | **yes** | 403 |
| Match history reach (`/profiles/…/matches`, `/maps/…/match-history`) | 30 days | 45 days | **unlimited** | 45 days | 45 days |
| Lobby reach (`/lobbies/:r/:b/:rec`, `…/match`) | 45 days | 90 days | **unlimited** | 90 days | 90 days |
| `/lobbies/active` `includeSlotsJoinInfo`, `includeJoinHistory`, `recentlyClosedThreshold` | 403 | 403 | **yes** | 403 | 403 |
| `/maps?showPrivate=true` | only with `authorHandle` (author allows private listing) or `archiveHash` | same | **any** | same as logged in¹ | same as logged in |
| Page size cap (`?limit=`) | 100 (player-base 300) | 100 (player-base 500) | **10000** | 100 (player-base 500) | **10000** |
| Rate limit | 100 / 40 s | 100 / 40 s | 100 / 40 s² | 100 / 40 s | 100 / 40 s² |

¹ With `authorHandle`, the privacy bypass in `isProfileAccessGranted` always permits it.
² See Known gaps: the ×5 (Overseer) and ×10 (SuperAdmin) multipliers never apply.

The reach limits live in `MatchHistoryMaxAgeDays` and `LobbyMaxAgeDays` in
`src/api/plugins/accessManager.ts`. A row older than the limit is filtered out of lists; a single
lobby or match older than the limit returns 403.

## How map and profile access is decided

Both `isMapAccessGranted` and `isProfileAccessGranted` check in this order; the first match wins:

1. **Moderator or DataHoarder**: granted.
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
| `mapPubDownload` | true³ | public map download hashes withheld |
| `mapPrivDownload` | false³ | private map / private revision download hashes withheld |
| `mapPrivDetails` | false | private map details denied |
| `mapPrivListed` | false | private maps not listed under the author |

³ For map checks, an unset download preference is forced to `false` if the author was online
within the last 4 years.

## Known gaps

- **Privileged rate limits are dead code.** fastify-rate-limit runs at `onRequest`, before the
  auth `preHandler`, so `max()` in `webapi.ts` never sees `userAccount`.
- **`/lobbies/history` has no age limit**, and with `includeMatchResult` or
  `includeSlotsProfile` it bypasses the lobby reach limit above.
- **`/maps/…/match-history` exposes rosters of unlisted games** within its window. Grouping
  rows by an identical `date` reconstructs who played together; that inference is otherwise
  restricted to Moderator or DataHoarder via `participants`.
- **`/lobbies/active` never returns slot profiles.** `includeSlotsProfile` is forced off for
  every request.
- **`participants` and `match/candidates` have no age limit** for those who can call them.
