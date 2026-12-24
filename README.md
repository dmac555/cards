# Card Cabinet

A plain HTML, CSS, and JavaScript site for David, Ezra, and Elijah's baseball and basketball cards. The frontend needs no React, build step, or software installed on your computer. GitHub Pages serves it directly from `web/`.

## Important: storage and privacy

Until shared storage is configured, the site is a **temporary preview**. Each person's cards stay in the open page's memory only and disappear when the page is reloaded or closed. They are not uploaded or saved in browser storage.

Shared storage uses a separate Node.js API and Supabase. It is **disabled by default**. With no login, selecting a name does not prove identity: if shared storage is enabled, anyone who can reach the API can read, add, change, or delete all three collections. An unlisted URL and CORS do not make it private.

No Supabase project has been accessed or changed, and `api/supabase/schema.sql` has not been run. Review it and approve the database change before applying it. It creates a `public.cards` table, enables row-level security, and creates no public table policies; it fails if a `public.cards` table already exists rather than altering it. The API uses a server-only service-role key and bypasses RLS.

## Publishing the frontend

The files must first be committed to GitHub. Once the changes are committed:

1. In the GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment**, choose **GitHub Actions**.
3. The included workflow publishes the plain HTML site when changes are pushed to `main`. It also runs a JavaScript syntax check and the API's domain tests in GitHub Actions. No frontend packages are installed.

GitHub Pages is static-only. Publishing the frontend does not configure or deploy the API, connect Supabase, or enable pricing or photo identification. The preview will say that cards are temporary. If Pages is already configured for GitHub Actions, a push to `main` can publish the frontend automatically.

## Optional online features

These features require a separately hosted Node.js API. The API code is in `api/`; an API host needs Node 20 or newer and must install its dependencies. Deploying it can have hosting costs. Set only its **non-secret HTTPS base URL** in `web/config.js`; never put keys or passwords in website files. Configure `WEB_ORIGINS` on the API host to include the GitHub Pages origin, e.g. `https://dmac555.github.io`. CORS is not an access-control mechanism.

All provider routes are off by default. To enable them after reviewing the risks, set `ENABLE_PUBLIC_PROVIDER_APIS=true` and `PUBLIC_PROVIDER_APIS_ACK=I_UNDERSTAND_PROVIDER_ENDPOINTS_ARE_PUBLIC` on the API host. These routes have no login: anyone who can reach the API could use your API quotas and potentially cause charges. Configure provider limits and billing alerts before enabling them.

- **Photo suggestions:** add a server-only `GEMINI_API_KEY`. A card photo is sent to Google Gemini, not stored by this app. Suggestions may be wrong and can be edited before saving. Google currently says free-tier content may be used to improve products; see [Gemini pricing and terms](https://ai.google.dev/gemini-api/docs/pricing).
- **Active eBay listings:** add server-only `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` from an eBay developer application with Browse API production access. Approval and [API limits](https://developer.ebay.com/develop/api/buy/api_call_limits) are controlled by eBay. These are **asking prices**, not completed sales. The app does not scrape eBay.
- **Completed eBay sales:** eBay says its official [Marketplace Insights API](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html) is restricted and not open to new users. The optional [The Card API](https://www.thecardapi.com/docs) integration uses only its records marked as confirmed paid prices. Results are title matches, not guaranteed exact card or grade matches. The app displays derived averages, not individual sold records, and stores dated averages as history.
  - Review [The Card API pricing](https://www.thecardapi.com/pricing) and [terms](https://www.thecardapi.com/terms). Its free tier currently does not permit persistent API-result storage. Plus is currently $19/month, or $16/month billed annually; prices, eligibility, and terms can change.
  - Only with a plan that permits the intended persistent storage, set server-only `THE_CARD_API_KEY` and `THE_CARD_API_STORAGE_ACK=I_HAVE_A_PLAN_THAT_ALLOWS_PERSISTENT_STORAGE`.
- **Price history:** Refresh records separate dated snapshots for asking averages and confirmed sold averages. History starts when you refresh; it is not an appraisal or a complete marketplace history.

## Optional shared collections

Only if public read/write access is acceptable and the database change has been approved:

1. Review `api/supabase/schema.sql` and run it yourself in the intended Supabase project.
2. On the separate API host, configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as secrets.
3. Set `ENABLE_SHARED_COLLECTIONS=true` and `PUBLIC_COLLECTIONS_ACK=I_UNDERSTAND_ANYONE_CAN_READ_AND_EDIT` on the API host.
4. Configure the API's HTTPS URL in `web/config.js` and republish the frontend.

Do not post secret keys in GitHub or in this chat. Temporary preview cards are not automatically imported into shared storage.
