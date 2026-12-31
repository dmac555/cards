# Card Cabinet

A plain HTML, CSS, and JavaScript site for David, Ezra, and Elijah's baseball and basketball cards. GitHub Pages serves it from `web/`; its publishing workflow generates PNG icons from the SVG artwork.

## Important: storage and privacy

Cards, front and back photos, manual values, value history, and favorites require a separately hosted API connected to Supabase. Until shared storage is configured and reachable, the app cannot load or save cards; it does not silently save new cards on the device. Only the last selected collector is remembered in browser storage. Dark mode is the default; changing it lasts for the current page session.

The logo and SVG browser-tab icon follow the site's light/dark toggle. Installed and home-screen icons, and the fallback PNG favicon, use the default dark design; operating systems do not update them with the site's theme. When hosting outside the GitHub Pages workflow, generate the 32, 180, 192, and 512 pixel PNGs from `web/src/icon-dark.svg` as shown in `.github/workflows/pages.yml`.

Select a card's picture or information to view or edit details or add front and back photos. To transfer an existing card, choose **Transfer** below Notes, select a different collector, and confirm **Transfer card**. Confirming also saves any edits in the form. Both photos appear side by side when available. Sort the collection and pinned cards by newest, manually entered value, or player name; cards without values appear last in either value order. Cards can include a parallel/refractor, numbered pair (both numbers), relic description, and autograph and Rookie checkboxes; entered details appear in the card title. Entering "rookie" in notes checks Rookie automatically; you can also change the checkbox yourself. The Value section totals the selected person's manually entered USD estimates. Its history records changes to the total, including cards added, removed, or transferred. Cards without a value are excluded. This is not live market data or a measure of investment performance. Photos are reduced in size before upload. The app refreshes the collection periodically; if a card has changed elsewhere, an edit or deletion is rejected instead of overwriting it.

Set **Quantity** below Notes to the number of copies represented by that entry. A transfer can move some or all copies; the original collector retains the remainder. Edits and photos apply to both entries after a partial transfer. Manual value is per copy, and portfolio totals multiply it by quantity. Removing an entry removes all its copies.

Choose a relic type or select Other to enter a description. None is the default, and existing custom relic descriptions remain editable.

Earlier versions saved cards in the browser. After shared storage is connected, **Import previously saved cards** uploads those cards from the current browser without overwriting existing shared IDs. Repeat on each device that has old cards. Import preserves current card details, values, and any saved photos, but not old portfolio history. It keeps the old browser data as a backup; importing again after deleting a shared card may restore it. Review before clearing browser data.

Shared storage is **disabled by default**. With no login, selecting a name does not prove identity: anyone who can reach the API can read, add, change, transfer, or delete all three collections. An unlisted URL and CORS do not make it private. Supabase and API hosting have usage limits and may incur costs.

`api/supabase/schema.sql` is intended for a **new dedicated project**, not an existing installation. Review and approve it before applying: it creates `public.cards` and `public.portfolio_events`, triggers and an index, enables row-level security, and creates no public table policies. The API uses a server-only service-role key and bypasses RLS.

For an existing installation, `api/supabase/add-card-details.sql` is a one-time additive migration: it adds numbered, relic, and autograph columns with empty defaults, preserving existing cards. It does not change access policies. Back up the database, review and approve the migration before running it, then deploy the updated API before the frontend. The frontend refuses to load or save cards until the updated API is available. If frontend deployment happens first, wait for the API deployment and reload.

`api/supabase/add-rookie.sql` is a one-time migration that adds a Rookie checkbox and checks it on existing cards with "rookie" in their notes, ignoring capitalization. Notes, values, and access policies are unchanged; matching cards' versions increase, so reopen any edits in progress. Back up and approve the migration before applying it, then deploy the updated API before the frontend. The new frontend requires the updated API to avoid silently losing Rookie data.

`api/supabase/add-card-quantity.sql` is a one-time migration to run after the card-details and Rookie migrations. Existing entries start with quantity 1; it updates value-history accounting and adds an atomic transfer function restricted to the service role. Back up and review the migration first, then deploy the updated API and frontend. Both require the migration.

## Publishing the frontend

The files must first be committed to GitHub. Once the changes are committed:

1. In the GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment**, choose **GitHub Actions**.
3. The included workflow publishes the plain HTML site when changes are pushed to `main`. It also runs JavaScript syntax checks and the API and frontend tests in GitHub Actions. No frontend packages are installed.

GitHub Pages is static-only. Publishing the frontend does not configure or deploy the API, connect Supabase, or enable photo identification. If Pages is already configured for GitHub Actions, a push to `main` can publish the frontend automatically.

Each card has a **Find on eBay** link that searches its details for Buy It Now listings, sorted by price plus shipping on eBay. The card editor also offers this link and, when configured, sold-comparison and asking-price searches using the currently entered details before saving. Search results are temporary and do not change the manual value. eBay listings are asking prices, not sold prices, and the link does not require the eBay API. Listings may be similar rather than exact matches, and taxes and shipping can vary. Existing stored provider histories are not deleted.

## Optional online features

These features require a separately hosted Node.js API. The API code is in `api/`; an API host needs Node 20 or newer and must install its dependencies. Deploying it can have hosting costs. Set only its **non-secret HTTPS base URL** in `web/config.js`; never put keys or passwords in website files. Configure `WEB_ORIGINS` on the API host to include the GitHub Pages origin, e.g. `https://dmac555.github.io`. CORS is not an access-control mechanism.

All provider routes are off by default. To enable them after reviewing the risks, set `ENABLE_PUBLIC_PROVIDER_APIS=true` and `PUBLIC_PROVIDER_APIS_ACK=I_UNDERSTAND_PROVIDER_ENDPOINTS_ARE_PUBLIC` on the API host. These routes have no login: anyone who can reach the API could use your API quotas and potentially cause charges. Configure provider limits and billing alerts before enabling them.

Sold-comparison searches, asking-price searches, and photo suggestions show a loading indicator until the request finishes.

- **Camera and photo suggestions:** On a supported phone browser, choose Front or Back and open the camera. The captured image is cropped to the frame, is not deliberately saved to the camera roll, and the camera stops when the form closes or the page is hidden. Saving uploads a reduced copy to the shared database. Camera access needs HTTPS and permission. You can also choose an existing photo. Set server-only `CARDSIGHT_API_KEY` to use [CardSight](https://cardsight.ai/pricing); `GEMINI_API_KEY` enables Google Gemini. When you choose **Suggest details**, the app tries CardSight first if configured and uses its result only when confidence is high. If it fails or confidence is medium, low, or unknown and Gemini is configured, the same photo is sent to Gemini and the app identifies the fallback. Without a Gemini key, the CardSight failure or confidence issue is shown; if Gemini also fails, both issues are shown. Each request can consume provider quota or incur charges. CardSight offers a free, capped tier; check its current pricing, terms, and privacy policy. Google says free-tier content may be used to improve products; see [Gemini pricing and terms](https://ai.google.dev/gemini-api/docs/pricing). Provider suggestions can be wrong: check sport, details, and parallel before saving.
- **CompSniper sold comparisons:** Obtain an API key from the [CompSniper dashboard](https://compsniper.com/) and set `COMPSNIPER_API_KEY` only on the API host, in addition to the public-provider settings above. Once configured, **Find sold comps** and **Refresh sold comps** on each card send its identifying details (not its photo or collector name) to CompSniper to search eBay sold listings. Each click requests fresh data and uses one successful search request; there are no automatic searches. Check [current plans and limits](https://compsniper.com/pricing): the free tier is limited, and searches can use paid credits. Anyone who can reach the public API can use your allowance or credits, not just the three collectors. Review provider limits and billing before enabling the key.

  Results and their average are temporary and do not modify saved values or Supabase. Listings mentioning PSA in their titles are hidden by default; uncheck the filter to include them without another search. The title filter can miss graded listings or hide unrelated mentions of PSA, and does not exclude other grading companies. They are provider-reported matches, not a guarantee of identical cards or prices paid. The average uses only usable USD prices from displayed listings, excluding shipping and unresolved Best Offers; when CompSniper reports a found accepted offer, its accepted price is used instead of the listing price. Other unavailable, non-USD or unconfirmed prices are excluded. Results may be similar, incomplete, or contain errors; review the listings and dates. This is not persistent price history, and refreshing the page clears the comparisons. See the [API documentation](https://compsniper.com/docs/api-reference) and [Best Offer documentation](https://compsniper.com/docs/best-offer-prices).
- **eBay active asking prices:** With server-only `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` configured, **Find asking prices** and **Refresh asking prices** search eBay Browse on demand. These are active asking prices, not completed sales, and each search uses eBay API quota. The app shows USD listings and averages the visible prices without shipping. PSA-titled listings are hidden by default; the filter can miss graded cards and can be changed without another request. Search matches may be different cards or grades, so check each listing. Results are temporary, do not change saved values or Supabase, and disappear when the page reloads. The public provider route can be used by anyone who can reach it. Review [eBay production access requirements](https://developer.ebay.com/api-docs/buy/static/buy-requirements.html); a successful request does not establish approval.
- **The Card API:** Its optional backend route returns completed sales but is not displayed on the site. Its free tier is personal-use only and allows session-only results; review [The Card API terms](https://www.thecardapi.com/terms) before use. The app does not scrape eBay.

## Shared collections setup

Only after public read/write access and the database change have been approved:

1. Create a new dedicated Supabase project. Review `api/supabase/schema.sql`, `api/supabase/add-card-details.sql`, `api/supabase/add-rookie.sql`, and `api/supabase/add-card-quantity.sql` and run them in that order yourself in that new project.
2. On the separate API host, configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as secrets.
3. Set `ENABLE_SHARED_COLLECTIONS=true` and `PUBLIC_COLLECTIONS_ACK=I_UNDERSTAND_ANYONE_CAN_READ_AND_EDIT` on the API host.
4. Configure the API's HTTPS URL in `web/config.js` and republish the frontend.

Do not post secret keys in GitHub or in this chat. Browser cards are not automatically imported; use the import button after the shared service is ready.
