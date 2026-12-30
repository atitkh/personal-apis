# Changelog

Versioned from 1.1.0 on (earlier history is in the git log). Each release is a `vX.Y.Z` tag; deploys name the tag they ran.
Rule: minor for a new feature or view, patch for fixes. One entry per release, newest first.

## Unreleased

- Work signals are kept (migration 079): kind, project, folder inside it, start and end, beside the hour in memory. A new signal, `kind: presence`, says when Atit wrote to an agent, never what. `signals.keep_days` limits how long (0, the default, is for good), and "Forget a time range" removes both.
- Connections: a page that takes the place of Connectors (the old address leads there). It shows the apps, where their data goes and which tools agents may use, with lines in between. The page of an app says what it brings in, switches it on and off, and adds more from what was found, with suggestions for one phone. The tools of a remote MCP server and their approvals work as before.
- Connections, the server: the hub signs in to Home Assistant itself and follows the chosen entities live, positions to Places and steps and other values to Health, and reads what it missed after a break. Address and token are set in the dashboard API (`/admin/api/connections`), the token is stored encrypted and never shown. The two scripts run beside it for a while under the same source name.
- Live screen: a new line on an agent's tile no longer jumps to the top of the tile for half a second; its class was also the one of the day's boxes.
- Live screen, map: zoom with two fingers, a double tap or the wheel and drag it to look around; it follows the agents again after 20 seconds. A tap on an agent in the strip keeps the map on that one until it is tapped again. A tap on a dot says what it is (`GET /live/places/at`), with the screen's own switches.
- Live screen: the line at the bottom of an agent's tile is a thin bar of its last ten minutes, or "Step 3 of 6" while it works through a list of steps. Work signals can carry the two numbers (`kind: steps`), never the words.
- Live screen: the timeline shows when each agent worked by itself, thicker for tests and builds; a step says how long it goes on; pull requests of finished tasks that wait to be merged are counted under the clock.
- Live screen: saving has a face at a conveyor belt that stamps parcels, deploying one on a small ship; before, both had a paper plane.
- Live screen: a face goes on with its animation where it was when a short step in between is over.
- Live screen, transit: a note or paper that is linked to exactly one project is a station on that project's line.
- Live screen: three faces loop without a visible end: the paper plane (saving, deploying) circles the face, the bricks (building) are a tower that sinks as it grows, and the terminal (running) scrolls.
- Live screen: an opened agent shows where it works: a box per project with the folders and things it and its helpers touched in the last hour, and who stands where.
- Live screen: reading and changing files in a folder plays the same ring or dot as reading and changing something in the hub.
- Live screen: a third view, Transit: a line for each project with the folders, tasks, papers and pull requests touched in the last 2 working hours as its stations, and the agents ride along the lines to what they touch next. It needs titles on the screen. Swipe to it, or choose it in Settings.
- Live screen: the hub knows the helpers of an agent apart (work signals take an optional mark, `by`, that never leaves the hub). Each has its own work, folder and place in the boxes and on the map, and an agent's own place no longer follows its helpers. An agent that only waits for its helpers counts as working. On the screen a helper is a small rounded square in its agent's colour, with a row or a place of its own to which it walks by itself; on its agent's tile one line says what the helpers do.
- Live screen: a screen can show a map view as well as the tiles. Swipe left or right, use the arrow keys or Settings to change it; dots at the bottom show where you are. Everything on the map has a fixed place that the hub keeps, projects as circles with their tasks inside, and a screen gets only the places it may see (migrations 071 and 072). The agents' faces walk to what they work on and leave a trail, a camera follows them calmly, and a strip below says what each one does; when nobody works the whole map is shown and nothing is drawn.
- Live screen: the faces show what an agent does (reading, searching, typing, testing, thinking and more, helpers beside it). With work signals an agent also moves between the folders of a project, its tile says "Testing in routes/live", and a long test no longer looks like silence.
- Live screen: what is being worked on is a box per project with its tasks, papers, notes and pull requests in it (from the links). Each agent's face stands on the thing it touched last and walks along with every call.
- Work signals: an agent's own tools can report the kind of work they do and the project folder (`POST /hub/signals`, with a token that opens nothing else, made on the Agents and Apps pages; migration 070). Kept in memory for an hour; a folder outside the known project locations is dropped.
- Links: asking for the links of a record needs access to that record's own domain; before, its title and some links were given anyway.
- Live screen: just after midnight, an agent coming back to something is no longer said to pick it up from another.
- Links include what a record's own fields say: a task's project and machine, the trip of a flight or a deadline, a paper's projects. They show in a record's links, the graph, hubs and unlinked, marked with the field they come from; they are changed there, not as a link. Nothing is copied into the links table. On the Graph page tasks have their own colour and switch, "part of" lines are stronger and mentions fainter, and a busy record keeps up to 8 of its 25 neighbour places for field links.
- Connectors: choose which inputs name the item a call is about (for Gitea owner, repo and the pull request or issue number). The activity log then saves those values and nothing else, Activity links the call to its project or task, and the live screen shows "PR #21, Personal API" as work instead of a tool. Approving a changed tool warns when such an input is gone.
- Live screen tells work from tools: a search, a list or a connected tool is a lighter line and a tick on the path, and no longer something being worked on or a block of the day. With a task the path shows its project above and everything else below, and what belongs to another project is marked "not the task".
- Activity and the Live screen say which digest an agent read ("Daily digest 2026-12-20"); before, only that it read digests.
- Live screen, easier to read at a glance: each agent walks a path of its last ten minutes (a height for each thing, dotted while quiet); under the clock stands what is being worked on, with the faces of who is on it, and one agent picking up from another; an agent with an open task that goes quiet falls asleep; a finished task says what it took; when everyone rests, the day's work stands in blocks.
- Live screen: in a low tile (three agents on a tablet) the note no longer runs into the activity strip; the tile drops what matters least.
- Live screen: the display stays on after the page updates itself. An outer page that never reloads keeps it on (Safari forgets the permission on every load).
- Stats, Life: hours of work, meetings, class and driving, by week and by day, when he is active and where. Work counts the stretches in which something was done, once for parallel projects, not the whole time from the first activity to the last.
- Stats has tabs: Life, Travel (a map of every flight with the running trip marked, trips through the year, airlines, by year), Work (shipped and decided against the period before, project log entries by project and day, papers by stage) and Hub.
- `GET /hub/timezone`: the zone he is in, for jobs that run on his clock. Needs a key with lifelog or trips read; not in the activity log.
- Trips have an optional time zone for trips without flights, offered from the destination; the hub follows it from the first day to the last. A trip soon without flights or a zone is in "Needs you". Flying back within a day counts as a visit, not a stop (migration 068).
- New Overview: the running or next trip, what waits for you (with pull requests to merge), the next deadlines, what was worked on by project, the agents and the latest log entries; the hub's own health is one line (`GET /admin/api/today`).
- "Today" follows the running trip: deadlines, trips, the briefing, vehicles, wardrobe and the Live screen use the zone of the last place landed (Settings, Time zone, Follow my trips; on by default). The lifelog files each line under the day where he was. Stats ranges and backups keep the home zone.
- Agent tasks show their pull request, found in the project's Gitea repo by the task's result branch: a To merge column, the state and review on the card and in the task, and agents can claim a finished task again while its pull request is open (migration 067).
- Live screen: changed words cross-fade, shown cards grow out of their agent's tile and fold back, rows come in one by one, a finished task and an approval draw a tick, and text no longer re-wraps while tiles resize.
- Agents can also show a short list or checklist, a project (status, next step, last log entries) and the coming deadlines on the live screens (migration 066).
- Live screen: tiles no longer replay their last actions every minute, and an opened agent keeps its scroll position.
- Live screen: a working tile shows its last actions, a face that reacts and a pulse of reads and changes; a tap opens it with the task, what the agent wrote and its past hour, within the screen's privacy switches.
- Live screen: keeps the display awake properly (asks again when the system takes the lock back), and Settings says whether a screen that is on is managing to.
- Agents can show a picture, outfit, trip or flight on the live screens (MCP tool `screens`, migrations 064 and 065), when Live screens is Read and write under Agents, Access: 5 minutes by default, waiting up to 12 hours when no screen is on, tap to fill the screen. Needs the key's screens access and "May show things" per agent (off at first). Personal things only reach screens that allow them.
- Live screens: the tile of an agent says which connected tool it uses at the moment (“Gitea: changing pull request”), also while it works on a task.
- Live screens can approve waiting tasks, when their switch in Settings is on (migration 063, off for every existing link): tap the yellow tile, read the whole text, approve. A PIN is a choice per screen and locks after 5 wrong tries. A task that was edited since it was read is not approved, and Activity says which screen it came from.
- Live screens update at once: the hub sends what is new over one open connection (/live/stream). A screen that cannot keep one open asks every 4 seconds, as before.
- Live screens: an agent without a claimed task says what it is doing (“Working on …”, “Reading …”, “Working in Gitea”, “Finished: …”) instead of “Working across the hub”. Settings, Live screens can leave an agent out, and a connector can be marked personal (migration 062).
- Live screens: a full-screen page (/live) for a display that stays on, showing which agents work on what, everything they read and change, and tasks that wait for approval. After 30 quiet minutes only the clock is left. It opens with view-only links made in Settings, Live screens (migration 061), each with an end date and a choice of titles, agents' notes and personal things.
- Activity: every row about a record links to its page with its current title, agent calls included (they only printed the slug or number). Deleted records stay plain text. An agent's edit of a paper file or a digest now records which paper or digest it was.
- Featured: a tab on the Portfolio page to pick up to 12 entries and put them in order (migration 060). /portfolio/atit/full carries their ids as `featured`.
- Awards: a tab on the Portfolio page with title, year, who gave it, kind, place, a linked project, paper or entry, and a photo or certificate (migration 059). Shown ones are in /portfolio/atit/full as `awards`, and one with a place puts the winner badge on its linked card. The portfolio agent tool has an awards action.
- Portfolio page: everything the website shows (projects, papers, press and events) as picture cards or a table, with search, filters and what is missing. A click opens a window to read and edit it, show or hide it, and, for press and events, compare, restore or delete it. New entries are added there. Public details can take their picture and PDFs from Assets.
- Portfolio: press, talks and events are records of their own (migration 058) instead of lines in atit.json, so the dashboard can add, edit, hide and delete them, with earlier versions kept. scripts/portfolio-entries-import.js files the existing ones; the public answers do not change. The public id of a deleted project, paper or entry is never given again.
- Papers: BibTeX of one paper or of all published ones, to copy or download (the key is the paper's slug, so it stays the same). The briefing says when a paper gained citations in the last 3 days and when a work on ORCID waits for a decision.
- Papers on the website: a "Show on website" switch on each paper (separate from its status, dashboard only), with its picture and PDF picked from the stored files. The publication cards of /portfolio/atit/full and /atit/publications now come from the hub instead of a live ORCID lookup (POST /atit/publications/refresh is gone); a paper a published project stands for shows as that project's citation count.
- Publications: a published paper keeps its DOI, authors, abstract, official venue, publisher, pages, date and citation count, filled from ORCID, CrossRef, OpenAlex and Semantic Scholar (daily, weekly or on demand). Values already in the hub always win; a different source value is kept beside them. ORCID works the hub does not have become suggestions to approve or dismiss. On the dashboard: a Publication section on each paper, suggestions and Sync now on the Papers page, and Settings, Publications.
- Assets page: every picture, animation, 3D file and PDF the hub stores in one place, with its size, what uses it, whether the public can open it, and which files nothing uses. Portfolio files can be uploaded there (PDFs too), named, replaced everywhere they are used, and deleted once nothing uses them. The files from the older /portfolio/atit/img, gif and pdf folders moved there too; their old links forward to the current file.
- Portfolio media: the hub can keep the public portfolio's pictures, animations and 3D gallery files and serve them at /portfolio/atit/media, with long caching. A file is public only while a published project or highlight uses it. scripts/portfolio-media-import.js lists what is still hosted elsewhere (dry run) and copies it in with --copy.
- Vehicles can have a 3D model (.glb, 25 MB at most) with a credit line: the vehicle page shows it first, with a 3D / Photo switch. Upload it on the page, or an agent can with the vehicles tool's set_model link. Wardrobe photos, vehicle photos and models now share one file store.
- Easier to use, mostly on phones: stat cards are small tiles, long filter-chip rows fold behind a button, the Projects board shows six cards per column, the agent task board fits its Done column, API keys and Apps are cards with a per-domain access summary (revoked keys hidden until asked for), and Switch off sits under the page.
- Connectors: the hub can relay tools from other MCP servers (remote, Streamable HTTP). Add one on the Connectors page, discover its tools and approve each as read or write; a tool whose definition changes upstream stops being offered until you review the before and after. Each connector has its own access scopes (mcp-name:read and mcp-name:agent-write) in the key editor, the consent page and Apps, Edit access; "All access" never includes them. Every call shows in Activity (tool name and outcome only).
- Vehicles: a new domain for the cars you keep, with mileage, fill-ups, service records, MPG, cost per mile and what is due next. A dashboard page with charts and a maintenance timeline, an agent tool that logs directly and files other changes as suggestions, search, links, graph and briefing reminders.

## 1.6.0 - 2026-12-14

### Changed

- The React admin is at `/admin`; the old pages are at `/admin-classic`, only with `ADMIN_CLASSIC_UI=on` (or `OAUTH_CONSENT_UI=classic`); `/admin-next` redirects. Agent tasks domain (migration 041): agents propose, the admin approves, agents claim, note, hand off, block and finish; claim returns the project's next step, gotchas and commands. MCP sends short server instructions on connect. `projects activity` takes `since`. Project and paper history drawers show one activity feed; the Activity page records every agent write (identifiers only) with agent calls under their own filter. Paper files: one-time upload links, image view, Office text copies. The OAuth router is built at startup. `scripts/deploy-ui.sh` builds and deploys the admin UI.
- Machines S5b: machines are their own domain (migration 040). A machine keeps its old device/network entity's number as its id, so links (`machines:N`), project location/deployment `host_id`, Tailscale status rows and the offline alert ids (`machines:N:offline-<date>`, now from the machines briefing hook; webhook payload domain `machines`) do not change. Create, rename, aliases, kind and description live on the machine (dashboard, `POST /hub/machines` and MCP `machines add/edit` with `machines:agent-write`); delete is dashboard-only and refused while a project names the machine; one name or alias per machine. Entities refuse the kinds device and network (`machine_kind`); an entity suggestion accepted as a device or network becomes a machine. Tailscale Add/alias/prune work on machine records. `scripts/machines-apply.js` (dry run by default, one transaction with invariants, idempotent) moves the 18 mirror entities' links, naming, notes and revisions into their machines, files `entity_redirects` and removes the entities; not applied yet. `scripts/extract-machine-specs.js` (one-off, read device entity notes) is retired.
- Name index S4b: new papers and projects no longer get a mirror entity (the project entity bridge linking and `scripts/entity-bridge.js` are gone; admin merge stays). Migration 038 adds `entity_redirects` (old entity id -> record) and `entity_suggestions.resolved_domain/resolved_record_id`; a stored `entities:N` of a removed mirror reaches its record in links (list and add), `[[entities:N]]`, the graph and MCP `entities get` (`moved_to`, only for keys that read that domain). `scripts/name-index-apply.js --db <file> [--apply]` moves the mirrors into their records in one checked transaction (dry run by default, idempotent). Not applied to live data yet (S4c).
- Name index S2: wikilinks, name fields and MCP `entities find` resolve through the name index; a mirror entity shows as its record. Stored link targets are unchanged.
- Paper co-authors, project collaborators, machine owner and deadline issuer are stored under the matching entity's name (by name or alias) and linked to it. API keys and agents can no longer write a new name that matches no entity (`unknown_name`); the dashboard can. Papers also accept a linked project by exact title.

### Added
- Wardrobe domain (migrations 042 to 046): items, outfits and wears; item photos (WebP, mirrored into the backup folder); import from a Whering export; collage editor with saved places per outfit item; Stats tab built from whatever values the fields hold; dashboard-only delete (items only when retired, never worn and in no outfit); a notice when two outfits have exactly the same items. MCP tool `wardrobe` with scopes `wardrobe:read`, `wardrobe:agent-write` and `wardrobe:agent-propose`.
- Wardrobe suggestions: agents can suggest any change (new item or outfit, changes to an item or an outfit, retire or restore, delete, log a wear) with `propose_*` actions, which work even when the domain is read only. The owner approves, edits or rejects each on the Wardrobe page, Suggestions tab; approval goes through the normal services, so every rule still applies.
- Local background removal for wardrobe photos: a capped `rembg` container (model `u2netp`, one request at a time) with a preview of original and cut-out before saving; MCP `set_photo` hands out a one-time upload link (like paper uploads). The original is used when the container is down.
- Dashboard: floating windows (`DetailModal`) replace side panels on the wardrobe, agent tasks, deadlines, places and agent key pages; agent task board, deadlines timeline, places cards and agent key cards.
- Projects: "Last activity" (newest of last commit, last log note and last edit) is the list label and default sort, and counts for the stale rule; a Refresh commits button on the project page.
- Wardrobe items open from Linked panels, search results, notes and the graph; `[[wardrobe:id]]` in notes; command palette entries; `g h` jumps to the wardrobe; the Access board and the switched-off notice know the domain. Agent tasks open from links too. `tests/domainCompleteness.test.js` now also checks these dashboard and graph surfaces.
- Dashboard pickers: entity search by name or alias (co-authors, collaborators, machine owner, deadline issuer) with "Add new", a linked-projects picker, suggestions for tags, venue and place, and a list of names not matching an entity.
- Dashboard API: `GET /admin/api/suggest?field=...` and `GET /admin/api/names/unmatched` (read-only).

## 1.5.0 - 2026-11-26

### Added
- OAuth for the agent endpoint `/hub/mcp`, so MCP clients (custom connectors and the like) can connect with the standard flow instead of an API key. Built on the MCP SDK's auth router: `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` (plain and `/hub/mcp`), `/authorize`, `/token`, `/register` (dynamic client registration) and `/revoke`. A 401 from `/hub/mcp` carries `WWW-Authenticate: Bearer resource_metadata="..."`.
- Clients are public: PKCE S256, authorization code and refresh token only, no client secret; redirect URIs must be https or http on localhost/127.0.0.1/[::1]. Registration is rate limited (20 an hour per address), capped at 50 clients, and clients never approved are removed after 7 days.
- Consent page `/admin/consent.html` (dashboard sign-in first when needed): the app, where it returns to, and what it may use. Read scopes of the domains agents can see are ticked (lifelog is not); writes sit behind "Allow changes" and are never ticked; `*` is never offered.
- Tokens: `hat_` access tokens (1 hour) and `hrt_` refresh tokens (30 days, rotated; reusing an old one revokes the grant), SHA-256 hashed at rest. They work only on `/hub/mcp`, never on the REST routes. Calls are audited like a key's (`oauth: <app>`).
- Connected apps page (Access group): each approved app, its scopes, when it was approved and last used, and Revoke. Activity shows `oauth_client_registered`, `oauth_grant` and `oauth_revoke` (under Keys).
- Migration 025 (`oauth_clients`, `oauth_pending`, `oauth_grants`, `oauth_codes`, `oauth_tokens`). New setting `HUB_PUBLIC_URL`; OAuth is off unless it and `ADMIN_KEY` are set. API keys are unchanged.

## 1.4.0 - 2026-11-16

### Added
- Notes domain: free-form markdown notes with title, tags, pinned, trash (restore or delete forever) and revisions you can restore.
- Hub editor: a Notes page with live preview, toolbar, autosave indicator and phone Write/Preview tabs. The preview is built from DOM nodes, never innerHTML.
- `[[wikilinks]]` link to any record and create a missing target from the popup; a `/` menu inserts links to trips, flights, places and other records. Links are synced into the record links (`mentions`), appear in Linked, and unresolved ones show as missing.
- Notes appear in the graph, search, embeddings, Activity and the Overview board; shortcut `g w`.
- Agent tool `notes` (list, get, search; add, append, edit) and REST `/hub/notes` (no remote delete).

### Changed
- Test runs no longer print the request log, and `scripts/capped.sh` runs a command to a log file and prints only the summary.

## 1.3.0 - 2026-11-16

### Added
- Switched-off domains show in the admin: the rail link is dimmed, struck through, with a power glyph and the accessible name "<Domain>, switched off"; the collapsed rail, phone tab bar, More sheet and command palette mark them too.
- A domain page that is off shows a notice above the page header with Turn on and an Agent access select (off / read / write). A domain that is on has a quiet Switch off button (with confirm) in the page header.
- The Overview board, the notice and the rail share one live state, so a change shows everywhere without a reload.

## 1.2.0 - 2026-11-15

### Added
- Graph timeline (`T` or the clock button): a playhead over dated records or recorded links, play/pause/step/speed, a Records | Links switch, undated records shown next to their first visible neighbour. Records grow in beside their neighbours and fade out when scrubbing back; zoom, pan and dragged positions are kept. `?at=YYYY-MM-DD` keeps the playhead in the URL.
- Agent access to the graph: the `links` tool gains `neighbors` (a record's surroundings, 1 or 2 steps, with how each is linked), `hubs` and `unlinked`. Read only, limited to the domains the key can read; nothing is reached through a record the key cannot read (hidden ones are counted, not named).
- Graph payload: nodes carry `t` (one sortable day or null; weekly digest periods resolve to the week's last day), edges carry `created_at`.

## 1.1.0 - 2026-11-15

### Added
- Graph view (`#/graph`): Obsidian-style whole-graph overview (capped at 400 records, domain-clustered, live force simulation that sleeps), Global | Local switch, floating settings panel (filters, groups, display, forces), zoom/pan/drag/hover/select, soft focus with Back, touch and keyboard.
- Link labels on the graph (relation word on the lines, hover/select with direction), Link types filter (`?hiderel=`).
- Edit links mode in the graph (off by default; drag between records, remove with confirm; audited through the existing link endpoints).
- `GET /admin/api/graph/overview`, `/neighborhood`, `/hubs`, `/unlinked`; graph edges carry `note`.

### Fixed
- Linked panel: adding a duplicate link now says "Already linked" (the API answers `unchanged`).
