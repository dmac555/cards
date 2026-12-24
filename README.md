# Card Cabinet

A plain HTML, CSS, and JavaScript site for David, Ezra, and Elijah's baseball and basketball cards. The frontend needs no React, build step, or software installed on your computer. GitHub Pages serves it directly from `web/`.

## Important: storage and privacy

Until shared storage is configured, cards and pinned favorites are saved separately for each person in this browser on this device. They persist across reloads, but do not sync between devices or browsers and can be lost when browser data is cleared. Anyone with access to the browser can select any name. Photos are temporary and are not saved with cards.

Use the **Pin** button on a card to show it in that person's pinned cards. Once shared storage is configured, favorites are saved with their cards.

Shared storage uses a separate Node.js API and Supabase. It is **disabled by default**. With no login, selecting a name does not prove identity: if shared storage is enabled, anyone who can reach the API can read, add, change, or delete all three collections. An unlisted URL and CORS do not make it private.

No Supabase project has been accessed or changed, and `api/supabase/schema.sql` has not been run. Review it and approve the database change before applying it. It creates a `public.cards` table, including a `pinned` favorite flag, enables row-level security, and creates no public table policies; it fails if a `public.cards` table already exists rather than altering it. An existing installation would need a separately reviewed migration to add the `pinned` column before using this version. The API uses a server-only service-role key and bypasses RLS.

## Publishing the frontend

The files must first be committed to GitHub. Once the changes are committed:

1. In the GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment**, choose **GitHub Actions**.
3. The included workflow publishes the plain HTML site when changes are pushed to `main`. It also runs JavaScript syntax checks and the API and frontend tests in GitHub Actions. No frontend packages are installed.

GitHub Pages is static-only. Publishing the frontend does not configure or deploy the API, connect Supabase, or enable photo identification. If Pages is already configured for GitHub Actions, a push to `main` can publish the frontend automatically.

Each card has a **Find on eBay** link that searches its details for Buy It Now listings, sorted by price plus shipping on eBay. This does not require the eBay API. Listings may be similar rather than exact matches, and taxes and shipping can vary. Prices and price history are not displayed in the site for now; existing stored histories are not deleted.

## Optional online features

These features require a separately hosted Node.js API. The API code is in `api/`; an API host needs Node 20 or newer and must install its dependencies. Deploying it can have hosting costs. Set only its **non-secret HTTPS base URL** in `web/config.js`; never put keys or passwords in website files. Configure `WEB_ORIGINS` on the API host to include the GitHub Pages origin, e.g. `https://dmac555.github.io`. CORS is not an access-control mechanism.

All provider routes are off by default. To enable them after reviewing the risks, set `ENABLE_PUBLIC_PROVIDER_APIS=true` and `PUBLIC_PROVIDER_APIS_ACK=I_UNDERSTAND_PROVIDER_ENDPOINTS_ARE_PUBLIC` on the API host. These routes have no login: anyone who can reach the API could use your API quotas and potentially cause charges. Configure provider limits and billing alerts before enabling them.

- **Camera and photo suggestions:** On a supported phone browser, open a card form and choose **Open camera**. The captured image is cropped to the visible frame, held in page memory, and not deliberately saved to the camera roll; the camera stops when the form closes or the page is hidden. Camera access needs HTTPS and permission. You can also choose an existing photo. Set server-only `CARDSIGHT_API_KEY` to use [CardSight](https://cardsight.ai/pricing); when it is absent, `GEMINI_API_KEY` enables Google Gemini instead. The site sends the photo to the configured provider only when you choose **Suggest details**. CardSight takes precedence if both keys are present and errors do not silently fall back to Gemini. CardSight offers a free, capped tier; check its current pricing, terms, and privacy policy. Google says free-tier content may be used to improve products; see [Gemini pricing and terms](https://ai.google.dev/gemini-api/docs/pricing). Provider suggestions can be wrong: check sport, details, and parallel before saving. The app does not save photos.
- **Pricing APIs:** The backend's optional eBay Browse and The Card API routes remain available if configured, but the frontend does not display their pricing or price history while matching accuracy is being reviewed. eBay Browse provides active asking prices, not sold prices. The Card API returns completed sales; its free tier is personal-use only and allows session-only results. Review [eBay access requirements](https://developer.ebay.com/api-docs/buy/static/buy-requirements.html) and [The Card API terms](https://www.thecardapi.com/terms) before using those routes. The app does not scrape eBay.

## Optional shared collections

Only if public read/write access is acceptable and the database change has been approved:

1. Review `api/supabase/schema.sql` and run it yourself in the intended Supabase project.
2. On the separate API host, configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as secrets.
3. Set `ENABLE_SHARED_COLLECTIONS=true` and `PUBLIC_COLLECTIONS_ACK=I_UNDERSTAND_ANYONE_CAN_READ_AND_EDIT` on the API host.
4. Configure the API's HTTPS URL in `web/config.js` and republish the frontend.

Do not post secret keys in GitHub or in this chat. Cards saved in a browser are not automatically imported into shared storage.
