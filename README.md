# ZEUS OS web application

Browser-based React and TypeScript application with two portal views and a Node/Express API. Nearby EV station records come from the registry configured for the selected location; application records are stored in `server/data.json`.

## Start on Windows with one click

1. Install GitHub Desktop or download the repository ZIP and extract it to a normal writable folder.
2. Double-click **`START ZEUS OS.bat`**. On first run it checks for Node.js, attempts to install the LTS release with Windows Package Manager if needed, installs the project packages, creates a local `.env` from `.env.example`, starts the app, and opens the driver dashboard.
3. Leave the **ZEUS OS services** terminal window open while using the app. Close that window to stop the local services.

If Windows Package Manager is unavailable, the launcher opens the Node.js download page. Install the LTS release and double-click the launcher again. Municipal local sign-in credentials are shown on the sign-in page. Local records are saved in `server/data.json` and stay on that computer; they are excluded from Git.

## Run locally

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`. The Vite server proxies `/api` to the API on port `3001`. Local municipal sign-in uses `operator@zeus.local` / `ZeusLocal123!` and is accepted only outside production. `npm run dev` uses external station discovery and real records around a chosen location. Copy `.env.example` to `.env` to configure the local service. `npm run api` starts only the API, `npm run build` creates the production web bundle, `npm start` serves that bundle and the API when `NODE_ENV=production`, and `npm test` runs the unit tests.

## Deploy with Docker Compose

The included container builds the frontend, runs the Express API on port `3001`, serves the built single-page app, and keeps application records in a named Docker volume.

1. Copy `.env.example` to `.env`.
2. Generate unique URL-safe secrets (for example, `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`). Set `ZEUS_OPERATOR_TOKEN` and a JSON `ZEUS_DRIVER_TOKENS` map in `.env`, such as `ZEUS_DRIVER_TOKENS={"driver-001":"<driver-token>"}`.
3. Configure your station provider credentials. Set `ZEUS_DEFAULT_LAT` and `ZEUS_DEFAULT_LON` only if the deployment has a fixed network center; otherwise users choose a city/address or grant browser location access.
4. Start the deployment with `docker compose up --build -d`.
5. Open `http://localhost:3001`, then enter the operator or driver token in **Command portal → Settings**.

Put the service behind an HTTPS reverse proxy before exposing it publicly; browser geolocation requires HTTPS outside localhost. Records persist in the `zeus-data` volume. Back up that volume before replacing or migrating the deployment.

## Working local workflows

- Browse and filter station records from configured external providers. Station control requires an authenticated operator integration.
- Explore station markers on a MapLibre map with MapTiler streets when `MAPTILER_API_KEY` is configured, with OpenStreetMap tiles as a fallback, and hand off directions to Google Maps.
- Rank driver stations with the shared queue, occupancy, grid stress, and battery reserve logic.
- Reservation creation and cancellation require a charging operator booking integration.
- Submit UPI references and raise disputes; reference format validation is not payment verification.
- Record charging energy from a driver receipt or charger display, review reported sessions in the municipal portal, and view totals by report status. Carbon savings are estimated only when regional grid and vehicle factors are configured.
- Report charger faults, payment issues, or other incidents; safety keywords raise charger-fault priority and municipal operators can track each report through resolution.
- Show separate available, occupied, offline, faulty, and blocked EVSE counts when an OCPI provider reports status. Directory sources are marked as not reporting live availability.
- Review and update disputes, inspect analytics, queue calculations, grid indicators, AI briefing summaries, and audit history.
- Use the assistant against current station records; set `GEMINI_API_KEY` on the server to enable Gemini 2.5 Flash.
- Set `UPI_VPA` on the server to show a UPI payee QR for selected reservations.

## Configuration and limits

- `API_PORT` changes the API port (default `3001`). Update the Vite proxy if you change it.
- `ZEUS_DATA_FILE` changes the local JSON data path.
- `WEB_ORIGIN` sets the allowed browser origin for API requests.
- `GEMINI_API_KEY` is server-only. It is never returned by the config endpoint.
- `MAPTILER_API_KEY` is a browser-visible MapTiler key returned by `/api/config` for map tile requests. Restrict allowed origins and usage in the MapTiler dashboard. It does not enable TomTom traffic routing.
- `TOMTOM_API_KEY` is a separate server-side credential for traffic-aware route estimates; obtain it from TomTom.
- `UPI_VPA` is the merchant VPA displayed by the browser when configured. Real UPI references require a confirmed reservation and are recorded for manual municipal review; they are not settled automatically.
- `ZEUS_GRID_CARBON_KG_PER_KWH`, `ZEUS_EV_KM_PER_KWH`, and `ZEUS_COMBUSTION_KG_PER_KM` optionally configure a regional carbon comparison. Leave them blank when a defensible local factor is not available; the app then displays energy totals without estimating savings.
- `ZEUS_TEST_PAYMENTS=true` enables a local-only payment flow for checking payment and dispute records. These clearly marked test records do not transfer money and are disabled in production.
- `OCM_API_KEY` enables nearby station location discovery from Open Charge Map. It provides station directory data, not live availability.
- `NLR_API_KEY` enables U.S./Canada station directory lookup. It does not report live connector occupancy. Without it, supported areas use OpenStreetMap charging-station records through Overpass.
- `OVERPASS_API_URL` optionally selects an Overpass endpoint; the public OpenStreetMap endpoint is used by default and requests are cached to limit load.
- `ZEUS_DEFAULT_LAT` and `ZEUS_DEFAULT_LON` optionally select a fixed service-area center. Leave them blank to require browser location permission or a searched address; the live app does not assume a city.
- `ZEUS_CONTACT_EMAIL` optionally identifies this application in the server-side OpenStreetMap Nominatim request User-Agent.
- `OCPI_API_URL`, `OCPI_TOKEN`, `OCPI_COUNTRY_CODE`, and `OCPI_PARTY_ID` connect the server to a charging network's authenticated OCPI Locations endpoint. Copy `.env.example` to `.env` and use credentials issued by that network. OCPI EVSE status values drive live availability; provider booking, queue, price, and utility telemetry are not claimed unless separately integrated.

## Location and updates

- Location-aware pages request browser location when they open. The browser stores coordinates locally; the API receives them for nearby station queries. If permission is denied and no fixed center is configured, choose a city/address on the station page or select **Use my location** to retry. Browser geolocation works on `localhost` and secure HTTPS origins.
- Drivers can also search for a city or address. The server geocodes it through Nominatim, caches results for 24 hours, and throttles uncached requests.
- Mutations to the local JSON backend publish `database.changed` Server-Sent Events. Open clients refresh their records immediately and poll every 60 seconds as a fallback.
- NLR, OpenStreetMap, and Open Charge Map supply charging-location registry data, not guaranteed live connector occupancy, queues, or prices. Those fields are explicitly shown as unreported. Live availability requires an authenticated feed from a charging network; the ZEUS backend supports an OCPI Locations feed and refreshes it every 60 seconds. NLR records are cached for 10 minutes and OpenStreetMap results for 30 minutes; searches follow the selected location. OpenStreetMap public Overpass servers are best-effort and rate-limited.
- Driver energy entries are user-reported until reviewed; they are not meter readings supplied by a charge point. Incident priority is a rule-based triage aid and does not replace emergency services or operator assessment.
- Nominatim and Open Charge Map are external services. Their availability, rate limits, attribution requirements, and terms apply. Map tiles also need browser network access.

The deployment is a single-instance service using a JSON file in persistent storage. Operator APIs are protected by `ZEUS_OPERATOR_TOKEN` in production. Driver tokens in `ZEUS_DRIVER_TOKENS` map each driver identity to its records; use unique, randomly generated tokens and protect them as secrets. The app does not include password reset, account enrollment, or a third-party identity provider. UPI references are recorded for review and are not payment settlement. Real reservations require a station network booking integration. OCPI status is supported for live station/EVSE status, but queue, tariff, and utility telemetry require provider data or separate integrations. Map tiles require browser network access; a configured MapTiler key is included in browser map requests and should be origin-restricted.
