# Admin UI parity: old (`routes/admin/public`) vs new (`admin-ui/src`)

Features of the old admin that are missing or partial in the new app. Found by grepping labels and API paths,
not by running either UI: check the new page before building. `(check)` = weak evidence.
Refs are relative to `routes/admin/public/`. Batches are ordered by how soon a daily user would notice.

## Batch 1: moving around
- [x] Shortcuts: `g` then letter, `/`, `?` dialog, `[` side menu; Settings only points to the old list (`shortcuts.js`)
- [x] Palette: digest by date, key by name, actions such as theme and sign out (`palette.js`) (check)
- [x] Palette: results for projects, papers, places, flights, entities, preferences (`palette.js`) (check) Gap: no "New project" action (Projects has no create flow); keys open the Keys page, not one key.
- [x] Full-text hub search with "Nothing found" state (`views/search.js`)
- [x] Domain switched off: notice with Turn on and agent access, plus "Switch off" on each page (`domainNotice.js`, `domainState.js`) Note: Turn on + agent access + Switch off on 13 domain pages via shell/DomainNotice.
- [x] Old `#/...` deep links open the same record, incl. drawer forms like `#/flights/12` (`router.js`, `views/recordHref.js`) (check)

## Batch 2: linked records and history
- [x] Linked section (list, picker, remove) on deadline, flight and trip drawers (`views/linked.js`)
- [x] Linked section on preference, place, digest and lifelog episode drawers (`views/linked.js`)
- [x] Linked section and Entity link on machine and paper pages (gap: machines/papers use slug as link id, unverified server-side; paper entity link shown only if API returns entity_id) (`views/machinesPage.js`, `views/papersPage.js`)
- [x] History Compare (field diff, HistoryCompare in records.tsx) on trips, flights, preferences, places, lifelog; deadlines, machines, digests already had it; wherever the new History offers only Restore (`views/deadlines.js`, `views/trips.js`) (check per page)

## Batch 3: unsaved changes and forms
- [x] "Discard your changes?" guard on all record drawers (flights, deadlines, trips, places, preferences, entities, lifelog) (`ui.js`)
- [x] "Leave without saving?" on project, paper and machine editors (`views/projectsPage.js`, `views/papersPage.js`, `views/machinesPage.js`) (text editors, project row editors, paper facts and machine form; browser back/forward asks too)
- [x] Same guard in the digest editor, and Esc cancels editing (`views/digests.js`)
- [x] Booking and document references masked until Show (`views/flights.js`, `views/deadlines.js`, `views/trips.js`) (masked with Show toggle as in the old admin; the value arrives with the record, not fetched on click. In-app link clicks and browser back/forward are guarded; programmatic navigation is not)

## Batch 4: flights data entry
- [x] Airport autocomplete on From and To (`views/flights.js`, `/flights/airports`)
- [x] Home airport setting (`views/flights.js`, `/flights/settings`) (on the Flights tab; the old Settings page has none)
- [x] "Check before adding" duplicate warning, and edit a found flight before accepting (`views/flights.js`)
- [x] Found flights: show filter (waiting, added, dismissed, all) and bulk accept (`views/flights.js`) (check)
- [x] Passport and table filters in the URL (year, airport, airline, status), km/mi unit (`views/flights.js`, `passport.js`)

## Batch 5: live tracking
- [x] Refresh a flight from the data source (`views/flights.js`, `/flights/:id/refresh`)
- [x] Live details: delay chip, terminals, gates, baggage belt, aircraft (`flightlive.js`)
- [x] Locked fields with unlock, and source-says-cancelled hint (`flightlive.js`). Estimated times, terminals, gates, belt and registration are editable in the flight form and lock like other hand edits. Gap: "last refreshed" shows only this session's refresh (no stored timestamp used)

## Batch 6: flight maps
- [x] Flat route map with labels, local d3-geo outline, great-circle arcs, tooltips; year filter via stats, airport filter client-side, airline filter not available in stats (`mapviews.js`, `worldmap.js`)
- [x] Heat view and remembered map view choice (localStorage + ?map= in URL) (`mapviews.js`)

## Batch 7: globe
- [x] 3D globe: rotate, zoom, spin (`globe.js`, `globedata.js`, `mapviews.js`). `pages/FlightGlobe.tsx` (canvas, d3-geo orthographic), Routes | Heat | Globe switch; arcs follow the surface, not lifted (build-only, not seen in a browser)

## Batch 8: projects actions
- [x] Publish / unpublish with the public-text leak check results (`views/projectsPage.js`, `/lint`) (check: lint button exists)
- [x] Delete project with delete preview, and restore from history (`views/projectsPage.js`) (build-only; restore = history restore; no separate trash)
- [x] History drawer with compare on a project (`views/projectsPanels.js`)
- [x] Edit working notes and public page markdown with live preview (`views/projectsPanels.js`)
- [x] Row editors for repos, locations (machine picker), deployments, commands (`views/projectsPanels.js`) (check)

## Batch 9: Gitea and project tooling
- [x] Gitea activity panel, Refresh, and Refresh all (`views/projectsPanels.js`, `views/projectsBoard.js`)
- [x] Repo finder / suggestions to add projects (`views/projectsBoard.js`, `/projects/suggest-repos`)
- [x] Categories manager: add, rename, reorder, delete (`views/projectsCategories.js`); also from Portfolio
- [x] Stats header and "needs details" filters; status strip as filter (`views/projectsBoard.js`) (check) (stats header, status strip and needs-details already existed; added nothing; unlinked-machines filter added to the State select)

## Batch 10: papers
- [x] Add a paper (`views/papersPage.js`)
- [x] Delete a paper record with preview (`views/papersPage.js`)
- [x] Paper history: compare and restore (`views/papersPage.js`)
- [x] Paper log: view and add entries (`views/papersPage.js`, `${base}/log`)
- [x] Edit title, co-authors, tags, projects; files list parity (`views/papersPage.js`). GAP: entity link not editable (no admin route for it)

## Batch 11: lifelog reading
- [x] 24-hour strip and day summary (`views/lifelog.js`) (blocks and hourly bars are colored by kind, with a legend; gap: strip positions use wall-clock time, so DST days can be off by an hour)
- [x] Charts / lifelog stats (`views/lifelog.js`, `/lifelog/stats`, `charts.js`) (stats totals plus lines-per-source and per-hour bar charts)
- [x] Search raw lines across days, source and kind filters (`views/lifelog.js`, `/lifelog/sources`) (kind is filtered by the server; suggestions come from the chosen day and loaded matches, any kind can be typed)
- [x] Load more than the first 200 raw lines (`views/lifelog.js`) (200 per page)

## Batch 12: lifelog linking and clean-up
- [x] "Link lines from this day" to an episode, Link selected (`views/lifelog.js`; new has unlink only)
- [x] Delete all cancelled, with preview (`views/lifelog.js`)
- [x] Forget a time range, with preview (`views/lifelog.js`)
- [x] Episode history compare (`views/lifelog.js`)

## Batch 13: digests reading
- [x] Render markdown, with wikilinks and the Links list (`views/digests.js`, `markdown.js`)
- [x] Coverage calendar with arrow, PageUp/Down, Home/End keys (`views/digests.js`; coverage calendar replaces the month input) (calendar is above the list and, for daily digests, in the reader with the open day marked)
- [x] Previous / next day or week (`views/digests.js`)

## Batch 14: digests editing and history
- [x] Compare revisions in a side drawer (`views/digests.js`) (HistoryCompare, body only: side-by-side line diff, with a "Show whole texts" toggle)
- [x] `[[` and `/` menus in the editor, create entity from a link (`views/digests.js`, `views/noteMenus.js`)

## Batch 15: places
- [x] "Check a location" tester, with ranked other matches (`views/places.js`, `/places/resolve`) (reads only)
- [x] Needs a name: dismiss all, delete all, per-spot permanent delete, restore to waiting (`views/places.js`) (gap: no restore to waiting; neither the old page nor the API has it. Dismissed spots can be named instead)
- [x] Copy the importer command (`views/places.js`) (shown when there are no places yet, as before)
- [x] Place history compare and restore after delete (`views/places.js`) (check) Compare and revision restore exist (batch 2). Gap: no restore after delete; a delete removes the history too

## Batch 16: graph editing
In edit mode the hovered or selected record has a handle ring: drag it onto another record to link; dragging the record moves it. L links from here. Gaps: Settings are arrows, link labels, animate, reset only (no size or force sliders). Not tried in a browser.
- [x] Edit links mode (E): drag from one record to another, relation and note (`views/graphCanvas.js`)
- [x] Remove a selected link (`views/graph.js`, `views/graphCanvas.js`)
- [x] Drag a node to move it (`views/graphCanvas.js`)
- [x] Graph settings: animate, arrows, link labels, reset; hide relations `?hiderel=` (`views/graphCanvas.js`)

## Batch 17: graph timeline and lists
Space plays or pauses, records fade over time (links do not), and "New links are dated today" shows while editing at a past date. Not tried in a browser.
- [x] Timeline (T) with undated records (`views/graphTimeline.js`)
- [x] Unlinked records by domain, with link action (`views/graph.js`)
- [x] Domain toggle chips and search over the canvas (`views/graphCanvas.js`)

## Batch 18: notes smaller items
- [x] Ctrl+B, Ctrl+I, Ctrl+K in the editor (`views/noteEditor.js`)
- [x] Write | Preview switch on a phone (`views/noteEditor.js`)
- [x] Missing wikilink in preview offers to create the page (`views/noteEditor.js`)
- [x] `/` block menu parity and "Link to trip/flight/place/deadline" (`views/noteMenus.js`)
- [x] Revision compare before restore (`views/noteEditor.js`): side-by-side line diff against the note now; "Show whole texts" shows the old text rendered

## Batch 19: machines and entities smaller items
- [x] Machines figures line: totals, online, per site (`views/machinesPage.js`)
- [x] Machine page: projects that live or run on it, with links (`views/machinesPage.js`)
- [x] Entity drawer history compare; names queue "back to waiting" (`views/entities.js`, `views/entitySuggestions.js`)

## Batch 20: overview, stats, activity
- [x] Stats page: no route or nav entry; ranges and all charts (`views/stats.js`, `charts.js`). Per-card takeaway sentences added; recurring costs one labelled chart per currency (total and monthly average). Gap: simpler charts, no masonry; not seen in a browser
- [x] Channel board: domain power switch and Off / Read / Read and write selector (`views/overview.js`). Rows grouped (Daily life, Work, Knowledge) with On/Off switch and status colors. Gap: no cable drawing; the page notice (DomainNotice) still has no write warning
- [x] Overview refetch on tab return and every 60 s (`views/overview.js`)
- [x] Activity: sentences by day, type filter in URL, "Create a key" empty state (`views/activity.js`)

## Batch 21: keys, agents, portfolio, settings
- [x] Keys: per-domain scope editor, copy-once guard, 30-day calls (`views/keys.js`, `scopeEditor.js`). Scope editor and copy-once guard were already there; added 30-day calls and agent reach
- [x] Time zone "Test location" and folder tests (`views/settingsForms.js`). Already there
- [x] Portfolio `?q=` links from other records and detail view (`views/portfolio.js`). Already there (`?q=` filter; the old app has no per-entry view)

## Batch 22: sign-in, consent, mobile, PWA (needed before cutover)
- [x] Own sign-in screen; a 401 shows it and signing in returns to the same route (`views/signin.js`; `shell/AuthGate.tsx`, `shell/SignIn.tsx`). Same `/admin/api/login` and its messages; no server change
- [x] OAuth consent page for `/hub/mcp` (`consent.html`, `consent.js`). View at `#/consent?req=` (`pages/Consent.tsx`, sign-in first); redirect and framing headers done in commit 16c27ab
- [x] PWA manifest, icons, favicon, theme boot without flash (`admin-ui/public/`)
- [x] Phone bottom tab bar (`shell/TabBar.tsx`)
- [x] Loading skeletons and empty states with next action: page-load skeleton; actions added on Papers, Places, Entities, Lifelog day. Gap: not every in-page loader or empty list was reviewed
- [x] Self-hosted fonts: Inter is bundled through `@fontsource/inter` (the old Instrument Sans / Source Serif files are not reused)

## Note on toasts and undo
Neither admin has a general Undo; recovery is trash, restore and history. No separate item.
