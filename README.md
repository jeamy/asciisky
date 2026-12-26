# ASCII Sky – RabbitMQ/PostgreSQL Test Application

<a href="https://asciisky.eibrain.org/"><img src="doc/screenshots/00-title.webp" alt="Screenshot of ASCII Sky in the “Star chart” theme: the night sky over Vienna on 26 December 2026 at 21:21 as a map in brown ink on parchment, with Orion, Sirius, Taurus and Gemini, the Milky Way, ecliptic and celestial equator. The selected Jupiter stands low in the east; on the right are its data, its altitude over the night and its four bright moons."></a>

<sub>The winter sky over Vienna in the theme “Star chart”, with Jupiter selected. The interface is available in English and German. Try it: <a href="https://asciisky.eibrain.org/">asciisky.eibrain.org</a></sub>

ASCII Sky is a **test and demonstration application for the combined use of RabbitMQ and PostgreSQL**. Its astronomy UI displays the current positions of the Sun, Moon, planets, asteroids, and comets as ASCII art, while providing a realistic workload for queues, workers, caching, persistence, and deduplication.

The supported default setup is a **local, single-workstation system**: the web application, PostgreSQL, RabbitMQ, and the workers all run on one computer with Docker Compose and are used from a browser on that same computer. It is intended for development and experimentation, not as a production-ready public service. The repository also contains historical and experimental multi-host deployment material; that is outside the primary usage described here.

## Features

- Real-time tracking of celestial bodies (altitude and azimuth)
- Display of objects above and below the horizon
- Current moon phase visualization
- Rise, set, and transit times for all celestial objects
- Interactive object selection with detailed information dialog
- Distance and magnitude information for all objects
- Bright asteroids (minor planets) with apparent magnitude filtering and rise/set/transit times
- Comets using real MPC data with M1/k1 magnitude model, positions, and rise/set/transit times
- **User-adjustable brightness filters** for asteroids and comets (magnitude 10-20)
  - Accessible via ⚙️ button under "Visible Objects"
  - Filters saved per user in `user_settings.json`
  - No cache invalidation when filters change; filtering is applied in API routes and cached positions are unfiltered and reused
- The fixed sky, computed in the browser from `static/data/` (sources and licences: [SOURCES.md](static/data/SOURCES.md)):
  - 5,000 stars drawn as characters by brightness, more of them as you zoom in, with names
  - All 88 constellations, or those of nine other cultures (Chinese, Norse, Sami, Hawaiian, …)
  - The Milky Way as a band of `░▒`, ecliptic, celestial equator and pole
  - Messier objects and some 450 more galaxies, clusters and nebulae; radiants of the active meteor showers
- **Search** for planets, stars, deep-sky objects and constellations
- **Tonight**: darkness, cloud cover (Open-Meteo), Moon, best time for every planet, showers, best deep-sky objects
- **Sky calendar** for a year: eclipses and close approaches with their visibility at your location, oppositions, elongations, showers
- **ISS, Tiangong and Hubble**: visible passes of the next five days with their path (orbits from SatNOGS or CelesTrak, renewed twice a day)
- Altitude over the night for every object, positions of Jupiter's four bright moons
- **Full screen** with smooth pan and zoom and a time panel (slider over the day, time-lapse through the night)
- **Live compass** on phones: the map follows where the phone points
- Can be added to a phone's home screen
- Auto-updates every 60 seconds
- Internationalization (i18n) with German as default language
- Simulated time controls (optional): view the sky at a chosen UTC time
  - Extended navigation controls: day back, hour back, reset to current time, hour forward, day forward
  - Clickable time display for entering any custom date and time
  - Frontend appends `?time=<ISO8601>` to API calls automatically when enabled
  - Automatic background precomputation for smooth time navigation
- Yearly sunpath overlay for the current location
  - Toggleable SVG overlay with sunrise/sunset curves for the whole year
  - Hover tooltips with localized date, sunrise, sunset, and day length in hours and minutes
  - Visualization of astronomical, nautical, and civil twilight as colored bands
  - Monthly markers (vertical lines) on the 1st of each month with short month labels at the bottom
- **Planisphere view** (circular sky map)
  - Toggle between horizon and planisphere view
  - Physically consistent projection of objects above and below the horizon
  - SVG horizon overlay aligned with the ASCII sky grid
- Minimalist UI design with optimized space usage
- Horizontal navigation with arrow controls and mouse drag panning
- Labels for bright asteroids, comets, and constellations
- Responsive design with mobile/tablet support
- Smooth zoom with wheel or two fingers, 360° down to 40° field of view
- PostgreSQL database backend for efficient data storage and retrieval
- RabbitMQ message queue with distributed compute workers (scheduled precompute and cache-miss tasks), scalable across multiple hosts; see [API Request Flow](doc/ARCHITECTURE_FLOW_API.md)
- **Distributed duplicate-work protection**: deterministic RabbitMQ message IDs + PostgreSQL advisory locks
  - Message IDs make equivalent tasks identifiable in logs and tooling; standard RabbitMQ queues do not deduplicate on this property
  - Advisory locks serialize equivalent computations across workers that use the same PostgreSQL instance
  - Locks are released explicitly after processing and automatically when their database connection closes
- **Vectorized computation path**: NumPy-based orbit propagation, geometry, and magnitude calculations
  - Asteroids use an H filter, a rough apparent-magnitude filter, then batched propagation and H–G magnitude evaluation
  - Comets use an M1 filter followed by vectorized geometry and M1/k1 magnitude evaluation
  - Rise/set/transit calculations remain limited to the brightest result subset because they are comparatively expensive
- Automatic nightly updates of asteroid and comet orbital data (configurable; default 4:00 AM)
- DataFrame-first loading from filesystem cache (pickled MPC DataFrames) instead of reparsing raw MPC text files

### Screenshots

Click a picture to enlarge it.

<table>
<tr>
<td width="50%" valign="top"><a href="doc/screenshots/01-horizon.webp"><img src="doc/screenshots/01-horizon.webp" alt="Horizon view with the Orion Nebula selected"></a><br><b>Horizon view</b>: stars, constellations, Messier objects with a legend, and the altitude of the chosen object over the night</td>
<td width="50%" valign="top"><a href="doc/screenshots/02-planisphere.webp"><img src="doc/screenshots/02-planisphere.webp" alt="Planisphere in the star chart theme"></a><br><b>Planisphere</b> with ecliptic and celestial equator, theme “Star chart”</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="doc/screenshots/03-fullscreen.webp"><img src="doc/screenshots/03-fullscreen.webp" alt="Full screen with the time panel"></a><br><b>Full screen</b> with smooth pan and zoom and the time panel, theme “Aurora”</td>
<td width="50%" valign="top"><a href="doc/screenshots/04-tonight.webp"><img src="doc/screenshots/04-tonight.webp" alt="Tonight dialog"></a><br><b>Tonight</b>: darkness, clouds, Moon and the best time for every planet</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="doc/screenshots/05-calendar.webp"><img src="doc/screenshots/05-calendar.webp" alt="Sky calendar"></a><br><b>Sky calendar</b>: eclipses, close approaches, oppositions, meteor showers</td>
<td width="50%" valign="top"><a href="doc/screenshots/06-iss.webp"><img src="doc/screenshots/06-iss.webp" alt="Path of the ISS on the planisphere"></a><br><b>ISS pass</b> with its path across the sky, theme “Twilight”</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="doc/screenshots/07-cultures.webp"><img src="doc/screenshots/07-cultures.webp" alt="Layers dialog with Chinese constellations"></a><br><b>Layers</b> and constellations of other cultures, here Chinese, theme “Blood”</td>
<td width="50%" valign="top"><a href="doc/screenshots/08-phones.webp"><img src="doc/screenshots/08-phones.webp" alt="Three phone screens"></a><br><b>On phones</b>: horizon, details as a bottom sheet, full screen</td>
</tr>
</table>

## Local Usage (Single-Workstation System)

The local Docker Compose stack runs these components on one machine:

- FastAPI web application and astronomy UI
- PostgreSQL for orbital data, user data, cached results, and advisory locks
- RabbitMQ for asynchronous task distribution
- Unified workers for scheduled precomputation and cache-miss tasks
- A nightly data updater and a precompute coordinator

This setup demonstrates the complete RabbitMQ/PostgreSQL processing path without requiring additional hosts.

### Prerequisites

- Docker with Docker Compose v2
- A current browser
- Internet access during the initial data download

### Quick Start

1. Clone this repository
2. Navigate to the project directory
3. Start the local stack:
   ```bash
   ./scripts/hybrid-setup.sh local
   ```
4. Open `http://localhost:8000` in a browser on the same computer.

The setup script creates `.env` from `.env.example` if necessary, builds the images, starts the services, initializes PostgreSQL, downloads the astronomy data, launches the RabbitMQ workers, and runs smoke tests. The first start can take several minutes because images and orbital data must be downloaded.

Local access points:

- Application: http://localhost:8000
- OpenAPI documentation: http://localhost:8000/docs
- RabbitMQ management UI: http://localhost:15672

The RabbitMQ login is taken from `RABBITMQ_USER` and `RABBITMQ_PASSWORD` in `.env` (development defaults: `admin` / `changeme`). These defaults and the published database/message-broker ports are suitable only for an isolated development machine. Do not expose this stack directly to an untrusted network.

### Daily Operation

```bash
# Show container status
docker compose ps

# Follow logs from all services
docker compose logs -f

# Stop the application and retain PostgreSQL/RabbitMQ data
docker compose down

# Start it again with the retained data
docker compose up -d
```

PostgreSQL and RabbitMQ state is stored in named Docker volumes. Normal restarts retain it. To deliberately remove containers **and all local database and queue data**, run:

```bash
./scripts/hybrid-setup.sh local --clean
```

### What the Test Application Demonstrates

- API requests use PostgreSQL as a cache and persistent data store.
- Cache misses create asynchronous tasks in RabbitMQ.
- Workers consume those tasks, calculate asteroid/comet positions, and write results to PostgreSQL.
- Deterministic message IDs and PostgreSQL advisory locks prevent duplicate work.
- The browser receives cached results while missing data can be calculated in the background.

See [API Request Flow](doc/ARCHITECTURE_FLOW_API.md) for the detailed processing path.

### Verification

```bash
# Run the RabbitMQ/PostgreSQL integration checks
./scripts/hybrid-setup.sh test

# Exercise an API endpoint
curl -s "http://localhost:8000/api/bright_asteroids?lat=46.7632&lon=14.8417&elevation=405"
```

### Experimental Multi-Host Deployment

The files below document an experimental multi-host topology. They are not required for, and are not the supported default of, the local single-workstation test application.

For deployment across multiple servers:

1. Configure `.env` file (see `.env.example`)
2. Optional: Create `.env.b` and `.env.c` for worker-specific settings (see `.env.b.example`, `.env.c.example`)
3. Run the production setup script:
   ```bash
   ./scripts/setup-production.sh
   ```

This deploys with **PostgreSQL advisory locks**:
- **Main Server** ($RABBITMQ_MAIN): Web UI, PostgreSQL, RabbitMQ, Data Updater
- **Worker Server B** ($RABBITMQ_B): Unified Workers with PostgreSQL Advisory Locks
- **Worker Server C** ($RABBITMQ_C): Unified Workers with PostgreSQL Advisory Locks

**PostgreSQL Deduplication Features:**
- PostgreSQL advisory locks prevent workers from computing the same cache key concurrently
- Standard RabbitMQ queues for task distribution
- Horizontal worker scaling against the shared RabbitMQ/PostgreSQL services

See `doc/PRODUCTION_DEPLOYMENT.md` for detailed deployment instructions and `doc/hybrid-deduplication.md` for duplicate-work protection details.

Compose files for production:
- `docker-compose.production.yml` — main server with PostgreSQL Advisory Locks
- `docker-compose.workers.yml` — worker hosts with Unified Workers and Advisory Locks

**Production Updates:**
```bash
# Update with PostgreSQL Advisory Locks verification
./scripts/hybrid-setup.sh update

# Check PostgreSQL Advisory Locks status
./scripts/hybrid-setup.sh test
```

### Docker Services

The application runs multiple services. In local development these are defined in `docker-compose.yml`, in production on the main server in `docker-compose.production.yml`, and on worker hosts in `docker-compose.workers.yml`.

**Core services (main server / local):**

- **`web`** – FastAPI web server (port 8000)
- **`postgres`** – PostgreSQL database with Advisory Locks support (port 5432)
- **`rabbitmq`** – RabbitMQ 4.1 message broker for task distribution (ports 5672, 15672)
- **`data_updater`** – Nightly data update service (runs via `nightly_data_updater.py`)
- **`precompute_coordinator`** – Coordinates creation of precompute tasks and publishes them to RabbitMQ
- **`precompute_worker`** – Stable production service name for unified workers on the main server; it consumes the precompute, asteroid and comet queues.

**Unified Workers (local + worker hosts):**

- **`unified_worker`** – Unified Worker(s) with hybrid deduplication
  - Handles all task types: scheduled precompute and asteroid/comet buckets requested by an API cache miss
  - Publishers take a persistent claim per task key (`precompute_task_claims`); workers hold PostgreSQL advisory locks while computing
  - A message that fails twice goes to the dead-letter queue `computation.dead`
  - Runs as a locally replicated service in `docker-compose.yml` and as scalable workers in `docker-compose.workers.yml`

**Unified Worker Architecture:**
- Loads shared Skyfield resources once per worker process and handles every task type
- Supports horizontal scaling across worker hosts connected to the same broker and database
- Uses PostgreSQL advisory locks to avoid concurrent work for the same computation key
- Deduplicates publications through persistent task claims in PostgreSQL, not broker-side
- **RabbitMQ 4.1** – Modern message broker with management UI and advanced features

 All services restart automatically unless stopped.

**Worker Scaling** (via `.env`):
```bash
# Main server (precompute_worker service runs the unified implementation)
PRECOMPUTE_WORKERS=4  # Unified workers on the main server

# Worker hosts (unified_worker in docker-compose.workers.yml)
UNIFIED_WORKERS=8     # Number of unified workers per worker host (handles all task types)
```

On worker hosts, `UNIFIED_WORKERS` controls `unified_worker` scaling. If it is not set,
the deployment scripts fall back to `PRECOMPUTE_WORKERS`.

**Duplicate-work protection configuration:**
```bash
ENABLE_HYBRID_DEDUPLICATION=true     # Legacy compatibility value; currently not read by Python
ASCII_SKY_DEDUPLICATION_TTL=300       # Legacy/configuration value; publishing code currently uses a fixed 5-minute message expiration
ASCII_SKY_ADVISORY_LOCK_TTL=300       # Passed to lock instrumentation; it does not expire a PostgreSQL advisory lock
```

### First Run and Data Management

- **First Startup**: The app automatically downloads and stores MPC orbital data in PostgreSQL database
- **Daily Updates**: The `data_updater` service automatically downloads fresh data at the configured hour (default 4:00 AM local time)
- **Loading**: Parsed MPC data is cached as pickled DataFrames on the filesystem; PostgreSQL stores orbital records and computed positions

### Cache Architecture

- **PostgreSQL Database**
  - All MPC orbital data (currently >1.1 million minor planets, ~4,000 comets)
  - Pre-computed positions cached per location and time bucket
  - Automatic nightly updates via `data_updater` service
  - Multi-host capable: All workers connect to central PostgreSQL instance
  - See `doc/ARCHITECTURE_DATABASE.md` and `doc/ARCHITECTURE_CACHE.md` for details

- **RabbitMQ Task Queue**
  - Async computation of asteroid and comet positions
  - Dedicated worker processes for parallel processing
  - Cache-first strategy: returns cached data immediately, computes missing data in background
  - Automatic retry and error handling

- Magnitude Filters
  - **User-adjustable filters** via UI (⚙️ button under "Visible Objects")
    - Range: magnitude 10.0 to 20.0 (adjustable in 0.5 steps)
    - Saved per user in `user_settings.json`
    - Cache automatically recalculated when filters change (may take several minutes)
  - **Default values** from environment variables:
    - Asteroids: `ASCII_SKY_ASTEROID_MAX_APPARENT_MAG` (default: 10.0)
    - Comets: `ASCII_SKY_COMET_MAX_APPARENT_MAG` (default: 14.0)
  - **Cache strategy**: All objects up to magnitude 20.0 are cached, filtering happens at API level
  - Current filter values exposed via `/api/filters` endpoint

### Without Docker

1. Ensure you have Python 3.14+ installed
2. Install the required packages:
   ```bash
   pip install -r requirements.txt
   ```
3. Run the application:
   ```bash
   uvicorn main:app --reload
   ```
4. Open your browser and navigate to `http://localhost:8000`

## Project Structure

### Core Application
- `main.py` - FastAPI application with celestial object calculation logic
- `bright_asteroids.py` - Bright asteroid pipeline (IAU H–G), Sun+orbit observation, event times
- `comets.py` - Comet pipeline using MPC data with M1/k1 magnitude model
- `db_utils.py` - PostgreSQL database utilities for efficient data storage and retrieval
- `nightly_data_updater.py` - Automatic daily updates of asteroid and comet data (default: 4:00 AM)
- `settings.py` - User/location settings; persists to `user_settings.json`
- `de421.bsp` - JPL ephemeris used by Skyfield

### RabbitMQ Workers (Unified Architecture)
- `workers/unified_worker.py` - **Unified Worker** (replaces separate asteroid/comet workers)
  - Handles all task types: precompute, asteroids, comets
  - Uses deterministic RabbitMQ message IDs + PostgreSQL Advisory Locks
  - Vectorized magnitude calculations for performance
- `workers/precompute_worker.py` - Backward-compatible entry point for `unified_worker.py`
- `precompute_coordinator.py` - Coordinates precomputation across workers (schedules tasks to RabbitMQ)

### Deployment Scripts
- `scripts/hybrid-setup.sh` - All-in-one local/production setup and diagnostics
- `scripts/setup-production.sh` - Multi-host production deployment
- `scripts/setup-firewall.sh` - Firewall configuration for production


### Frontend
No build step: plain ES modules, loaded by `templates/index.html`.
- `templates/index.html` - page shell (app bar, list, sky, details); `templates/admin.html` - user administration
- `static/js/` - JavaScript modules
  - `app.js` - bootstrap and wiring (settings, auth, view, controls, update cycle)
  - `skyGrid.js` - pure projection and ASCII grid (horizon with field of view, planisphere)
  - `skyView.js` - persistent sky stage: rendering per frame, Pointer Events (drag, pinch, wheel), hit test
  - `overlays.js` - SVG layers: grid, constellations, Messier
  - `skyData.js` - data loading with `AbortController` (the newest update wins)
  - `sunpathChart.js` - yearly sunrise/sunset chart
  - `settings.js`, `auth.js`, `i18n.js`, `constants.js`
  - `locationDialog.js`, `timeInputDialog.js`, `magnitudeFilterDialog.js`, `adminUsers.js` - dialogs (`<dialog>`)
  - `ui/` - DOM helpers, dialog base, formatting, list and detail panels, help
- `static/css/` - `tokens.css` (fifteen colour themes as `:root[data-theme]` tokens), `base.css`, `layout.css`, `sky.css`, `components.css`, `themes.css` (effects of the decorative themes) (cascade layers)
- `static/data/` - star, constellation, deep-sky and Milky Way data, written by `scripts/build_sky_data.py`
- `api/observing.py`, `api/routes/observing.py` - `/api/night`, `/api/events`, `/api/satellites`

### Documentation
- `doc/asteroids.md` - Asteroid position and magnitude pipeline (H–G model)
- `doc/comets.md` - Comet position and magnitude pipeline (M1/k1 model)
- `doc/planets.md` - Planet/Sun/Moon positions, magnitudes, and event times
- `doc/ARCHITECTURE_INDEX.md` - Architecture entry point
- `doc/ARCHITECTURE_FLOW_API.md` - API request flow
- `doc/ARCHITECTURE_CACHE.md` - Cache strategy
- `doc/ARCHITECTURE_DATABASE.md` - Database schema and data flow
- `doc/hybrid-deduplication.md` - Distributed duplicate-work protection

### Configuration
- `Dockerfile` - Docker configuration
- `docker-compose.yml` - Development Docker Compose configuration
- `docker-compose.production.yml` - Production configuration (main server)
- `docker-compose.workers.yml` - Worker servers configuration
- `.env.example` - Environment variables template (main server)
- `.env.b.example` - Environment variables template (worker server B)
- `.env.c.example` - Environment variables template (worker server C)
- `requirements.txt` - Python dependencies

### Scripts

#### Setup and Deployment
- `scripts/hybrid-setup.sh` - All-in-one local/production setup and diagnostics
- `scripts/setup-production.sh` - Experimental multi-host deployment
- `scripts/update-production.sh` - Experimental multi-host updates

#### Utility Scripts
- `scripts/setup-firewall.sh` - Production firewall configuration
- `scripts/init-postgres.sql` - PostgreSQL schema initialization
- `test_hybrid_deduplication.py` - Task-claim and advisory-lock smoke tests

## API Endpoints

The pages load scripts, styles and data from `/assets/<version>/…` (the files of `static/`, the version is a hash of their content), so a new deployment never mixes with cached old files.

All frontend calls use centralized API endpoint constants in `static/js/constants.js`.

- `GET /api/celestial` — real-time snapshot for Sun, Moon, and planets (rise/set/transit cached per local day)
- `GET /api/celestial/{body_id}` — real-time data for a single celestial body (computes only that body)
- `GET /api/celestial/sunpath` — yearly sunrise/sunset curve for the current or given location
- `GET /api/bright_asteroids` — bright asteroids with H–G magnitudes, distances and rise/set/transit times
- `GET /api/comets` — comets using MPC data with M1/k1 magnitude model and rise/set/transit times; see `doc/comets.md`
- `GET /api/zodiac` — zodiac and selected constellations for a location and time
- `GET /api/messier` — Messier objects for a location and time (the page computes them itself now, like `/api/zodiac`)
- `GET /api/version` — version of the page's files; open pages offer a reload when it changes
- `GET /api/night` — twilight, Moon and the bodies' tracks for the night of `time`
- `GET /api/events` — eclipses, conjunctions, oppositions, elongations, phases and seasons of the year from `time`
- `GET /api/satellites` — visible passes of ISS, Tiangong and Hubble in the next five days
- `GET /api/session/location` — get current session location (if set)
- `POST /api/session/location` — set session location; triggers background sunpath precompute
- `GET /api/config` — exposure of magnitude limits and constellation defaults to the frontend
- `GET /api/filters` — get current user magnitude filters (applied at API layer, caches stay unfiltered)
- `POST /api/filters` — update user magnitude filters
- `GET /api/user/settings` — get per-user settings (location, display, filters, theme, language, options)
- `PUT /api/user/settings` — upsert per-user settings
- `POST /api/auth/register` — register a new user (first user becomes admin)
- `POST /api/auth/login` — log in with username or email + password
- `POST /api/auth/logout` — clear current session
- `GET /api/auth/me` — return authentication status and basic user info
- `GET /api/admin/users` — list users (admin-only)
- `PATCH /api/admin/users/{user_id}` — update user (admin-only)
- `DELETE /api/admin/users/{user_id}` — delete user (admin-only)

### Simulated Time (optional)

The sky-data endpoints (`/api/celestial`, `/api/bright_asteroids`, `/api/comets`, `/api/zodiac`) accept an optional `time` query parameter to simulate calculations at a specific UTC instant. The value must be ISO 8601 and may end with `Z` or include a timezone offset. The backend normalizes it to UTC.

- Examples:
  - `/api/celestial?lat=48.2082&lon=16.3738&elevation=171&time=2025-01-15T21:30:00Z`
  - `/api/bright_asteroids?lat=48.2082&lon=16.3738&elevation=171&time=2025-01-15T21:30:00Z`
  - `/api/comets?lat=48.2082&lon=16.3738&elevation=171&time=2025-01-15T21:30:00Z`

Notes:

- Event windows (rise/set/transit) are anchored to UTC midnight of the simulated day.
- The response echoes `time` in UTC ISO format.
- The frontend simulated time controls persist an offset in minutes and, when enabled, automatically append `time=<ISO8601>` to requests.

Times returned by the backend are plain local `HH:MM`. The frontend appends the localized hour label.

### Zoom and Pan Functionality

The application provides zoom and pan functionality for desktop users:

- **Zoom Levels**: Toggle between 1×, 2×, and 4× magnification using the zoom button in the top-right corner
- **Pan Control**: When zoomed (2× or 4×), click and drag to pan vertically through the sky view
- **Visual Indicators**: 
  - Cursor changes to "grab" when hovering over zoomable content
  - Cursor changes to "grabbing" during active panning
- **Mobile Behavior**: Zoom and pan are automatically disabled on mobile devices (screen width ≤ 768px)
- **Reset**: Zoom level resets vertical offset when toggled

### Environment Variables

The application can be configured using the following environment variables in `docker-compose.yml`:

#### Distributed Host Configuration
- `RABBITMQ_MAIN` — Main server hostname used by workers (default: `asciisky.example.org`)
- `RABBITMQ_B` — Worker server B hostname (default: `rabbit-b.example.org`)
- `RABBITMQ_C` — Worker server C hostname (default: `rabbit-c.example.org`)
- `RABBITMQ_MAIN_IP` — Main server static IP used by `extra_hosts` in `docker-compose.workers.yml` (default: `203.0.113.10`)

Notes:
- These values are read from `.env` by `docker-compose.workers.yml` to resolve `POSTGRES_HOST`, `RABBITMQ_URL`, and `extra_hosts`.
- Replace the example hostnames/IP with your production domain names or static IPs.

### RabbitMQ Configuration
- `USE_RABBITMQ` - Enable RabbitMQ for async processing (default: true)
- `RABBITMQ_URL` - RabbitMQ connection URL (default: amqp://admin:password@rabbitmq:5672/)

With `ASCII_SKY_ENV=production` the processes refuse to start while `ASCII_SKY_SESSION_SECRET` is unset or
`POSTGRES_PASSWORD`/`RABBITMQ_URL` still use the `changeme` default; the production compose files require
`POSTGRES_PASSWORD` and `RABBITMQ_PASSWORD`. Session cookies are `Secure` in production
(`ASCII_SKY_HTTPS_ONLY=false` turns that off for a plain-HTTP setup).
- `RABBITMQ_PREFETCH_COUNT` - Prefetch count per worker (default: 1)

### Unified Worker Configuration
- `UNIFIED_WORKERS` - Number of unified workers (handles all task types) (default: 8)
- `PRECOMPUTE_WORKERS` - Number of dedicated `precompute_worker` instances on the main server (default: 4).
  On worker hosts it is used as a fallback if `UNIFIED_WORKERS` is not set.

### Precompute Configuration
- `ASCII_SKY_PRECOMPUTE_HOURS` – Number of hours into the future that the precompute coordinator generates tasks for (default: 720 = 30 days)
- `ASCII_SKY_PRECOMPUTE_LOCATIONS` – Optional JSON array of locations (`latitude`, `longitude`, `elevation`, `name`) used by the precompute coordinator in addition to the last global location, static `precompute_locations.json`, and all user locations from the database.
- `ASCII_SKY_LOCATION_RADIUS_KM` – Asteroid and comet positions computed within this distance (and the same time zone) also serve a location; the coordinator precomputes only one location per such area (default: 5, `0` disables it)
- `PRECOMPUTE_TASK_CLAIM_TTL` – Expiry for persistent duplicate-publication claims (default: 86400 seconds)

### Legacy Duplicate-Work Settings
- `ENABLE_HYBRID_DEDUPLICATION`, `ASCII_SKY_DEDUPLICATION_TTL`, and
  `ASCII_SKY_ADVISORY_LOCK_TTL` remain in Compose and environment examples but are
  currently not read by Python. PostgreSQL advisory locks have no TTL; see
  [`doc/hybrid-deduplication.md`](doc/hybrid-deduplication.md).

**Note:** The old separate worker variables (`ASTEROID_WORKERS`, `COMET_WORKERS`) have been replaced by `UNIFIED_WORKERS` for better resource efficiency.

### Data Update Configuration
- `ASCII_SKY_UPDATE_HOUR` - Hour of day for automatic data updates (default: 2, meaning 2:00 AM; Compose sets 2 on the main host and 4 on worker hosts)
- `ASCII_SKY_UPDATE_CHECK_SECONDS` - How often the updater looks for new source data (default: 1800; worker hosts: 300)
- `ASCII_SKY_DATASET_AUTHORITY` - `true` on the main host (default), `false` on worker hosts. The main host publishes the version (SHA-256) of its asteroid and comet source data in `data_updates` and drops positions computed from an older one. A worker whose data is not the published version hands its task back until its updater has caught up, so all buckets come from the same data.

### Magnitude Limits Configuration
- `ASCII_SKY_ASTEROID_MAX_ABSOLUTE_MAG` – Maximum absolute magnitude for asteroid prefiltering (Docker default: 14.0, code fallback: 12.0)
- `ASCII_SKY_ASTEROID_MAX_APPARENT_MAG` – Maximum apparent magnitude for asteroid processing/display (default: 10.0)
- `ASCII_SKY_COMET_MAX_ABSOLUTE_MAG` – Maximum absolute magnitude for comet prefiltering (Docker default: 20.0, code fallback: 18.0)
- `ASCII_SKY_COMET_MAX_APPARENT_MAG` – Maximum apparent magnitude for comets (default: 14.0)
- `ASCII_SKY_ASTEROIDS_EVENTS_MAX` – Max rise/set/transit computations per asteroid (default: 50)
- `ASCII_SKY_COMET_EVENTS_MAX` – Max rise/set/transit computations per comet (Docker default: 50, code fallback: 300)
- `ASCII_SKY_EVENT_GRID_MINUTES` – Event sampling interval; rise/set crossings are interpolated (default: 10)

### General Configuration
- `PYTHONUNBUFFERED` - Python output buffering (default: 1)
- `TZ` - Timezone for the application (default: Europe/Berlin)
- `ASCII_SKY_SESSION_SECRET` - Secret key for session encryption (required in production; Compose refuses a missing value)

## Documentation

### Core Features
- [Asteroids](doc/asteroids.md) - Implementation details for asteroid tracking
- [Comets](doc/comets.md) - Comet tracking and M1/k1 magnitude model
- [Planets](doc/planets.md) - Planetary positions and calculations

### Architecture
- [Architecture Index](doc/ARCHITECTURE_INDEX.md) - Entry point for architecture docs
- [API Request Flow](doc/ARCHITECTURE_FLOW_API.md)
- [Cache Strategy](doc/ARCHITECTURE_CACHE.md)
- [Database Schema](doc/ARCHITECTURE_DATABASE.md)
- [Production Deployment](doc/PRODUCTION_DEPLOYMENT.md)
- [Firewall Setup](doc/FIREWALL_SETUP.md)

## Technologies Used

- **Backend**: FastAPI, [Skyfield](https://rhodesmill.org/skyfield/), PostgreSQL with Advisory Locks
- **Performance**: NumPy vectorization for high-speed magnitude calculations
- **Message Queue**: RabbitMQ 4.1 with async workers (deterministic IDs + PostgreSQL locks for dedup)
- **Frontend**: HTML, CSS, JavaScript
- **Containerization**: Docker, Docker Compose

## Duplicate-Work Protection Quick Reference

**All-in-One Setup:**
```bash
./scripts/hybrid-setup.sh local           # Start local development (keeps data)
./scripts/hybrid-setup.sh local --clean   # Fresh start with empty database
./scripts/hybrid-setup.sh production      # Deploy to production  
./scripts/hybrid-setup.sh update          # Update production
./scripts/hybrid-setup.sh test            # Run tests
./scripts/hybrid-setup.sh summary         # Show overview
```

**How it works:**
- Publishers attach a deterministic `message_id` and a message expiration; the standard queues still accept duplicate messages.
- Before computing, workers acquire a PostgreSQL advisory lock derived from the normalized location, time bucket, and object type.
- A second equivalent task waits for the lock and then rechecks the cache, so it normally skips work completed by the first worker.
- The lock is connection-scoped, has no time-based expiry, and is released in `finally` or when the database connection closes.

**Monitoring:**
- RabbitMQ UI: http://localhost:15672
- Quick status: `./scripts/hybrid-setup.sh test`
- Complete overview: `./scripts/hybrid-setup.sh summary`

**Documentation:** See [`doc/hybrid-deduplication.md`](doc/hybrid-deduplication.md) for implementation details and limitations.

## Performance Optimizations

### Current Local Measurement (2026-06-30)

Measured with the repository data (1,552,856 asteroids and 958 comets), Vienna,
2026-06-28 12:00 UTC, Python 3.14.6 / NumPy 2.5.0. DataFrames were already loaded,
matching a long-running worker:

| Pipeline | Candidates/results | Wall time |
|---|---:|---:|
| Asteroids, magnitude ≤ 10 | 5,399 / 7 | 1.66 s |
| Comets, top results | 939 / 20 | 2.48 s |

These are current-path measurements, not a controlled before/after claim. Exact
times vary with data, event limits, cache state, and hardware.

### What Changed

**Asteroid pipeline (`bright_asteroids.py`):**
- Replaced bulk `observe(target)` loops with vectorised NumPy position arithmetic
  for heliocentric distance `r`, geocentric distance `δ`, and phase angle `α`.
- `observer.at(t)` is now called only for the small final output set (≤ 50 objects) to produce
  RA / Dec / Alt / Az — not for every candidate.
- Tightened the rough-magnitude pre-filter margin from **+3.0 → +1.5 mag** (26 % fewer candidates;
  profiling confirmed 0 bright objects missed at margin 1.0).
- Accuracy impact: < 0.001 AU in distance, < 0.001° in phase angle vs. the full light-time-corrected
  `observe()` path — negligible for H–G magnitude computation.

**Comet pipeline (`comets.py`):**
- Fixed `AttributeError: eccentricity` crash: `mpc.comet_orbit()` requires `eccentricity`,
  `perihelion_distance_au`, `inclination_degrees`, etc. as row attributes; the `_RowProxy` data
  dictionary was missing these MPC field aliases → all aliases now generated consistently.
- Fixed fractional perihelion-day handling (`perihelion_day = 20.3223` → float preserved in
  `ts.tt(y, m, d)`; previously truncated to integer).
- Same `target.at(t)` vectorisation as asteroids: `observe()` eliminated from the first pass,
  deferred to the final output loop only.
- Perihelion epochs are prepared during ingestion; full Skyfield targets are built only for final results.

### Vectorized Computations
ASCII Sky uses NumPy vectorization to reduce Python-loop and per-object astronomy overhead:

**Batched calculations:**
- Asteroid orbit propagation, geometry, phase angle, and H–G apparent magnitude
- Comet distance geometry and M1/k1 apparent magnitude
- Batch processing of candidate arrays

**Smart Pre-Filtering:**
- NumPy rough magnitude estimation
- Filters impossible objects before expensive Skyfield calls
- Asteroid pipeline: absolute-magnitude filter → rough apparent-magnitude filter (+1.5 mag margin) → vectorized precise calculation
- Comet pipeline: absolute-magnitude filter → vectorized calculation → apparent-magnitude selection
- Event-time calculations are capped via `ASCII_SKY_ASTEROIDS_EVENTS_MAX` and `ASCII_SKY_COMET_EVENTS_MAX`
- Event-grid resolution is controlled by `ASCII_SKY_EVENT_GRID_MINUTES` (default 10 minutes; crossings are interpolated)

### Database Optimization
- DataFrame-first loading from filesystem cache (pickled MPC DataFrames) instead of reparsing raw MPC text files
- Intelligent caching with TTL and precompute windows
- PostgreSQL advisory locks for database consistency
- Persistent precompute claims reduce duplicate queue publications across coordinator restarts
- Current, previous two, and next two hourly buckets receive the highest precompute priorities
- MPC updates invalidate only the changed asteroid/comet cache type, and unchanged datasets retain cached positions

## Skyfield 

This project uses Skyfield for astronomical calculations.

Skyfield: High precision research-grade positions for planets and Earth satellites generator
Rhodes, Brandon
Skyfield computes positions for the stars, planets, and satellites in orbit around the Earth. Its results should agree with the positions generated by the United States Naval Observatory and their Astronomical Almanac to within 0.0005 arcseconds (which equals half a "mas" or milliarcsecond). It computes geocentric coordinates or topocentric coordinates specific to your location on the Earth's surface. Skyfield accepts AstroPy (ascl:1304.002) time objects as input and can return results in native AstroPy units but is not dependend on AstroPy nor its compiled libraries.
Code site:
https://github.com/skyfielders/python-skyfield
https://pypi.org/project/skyfield/
Used in:
https://ui.adsabs.harvard.edu/abs/2019AdSpR..63.3795S
Bibcode:
2019ascl.soft07024R
Preferred citation method:
https://ui.adsabs.harvard.edu/abs/2019ascl.soft07024R


## Data Sources

The help page of the app lists the same sources. Details of the files in `static/data/`: [SOURCES.md](static/data/SOURCES.md).

| Source | Used for | Licence |
|---|---|---|
| [NASA/JPL DE421](https://ssd.jpl.nasa.gov/planets/eph_export.html) | Positions of the Sun, Moon and planets | public domain |
| [Skyfield](https://rhodesmill.org/skyfield/) | Computations on the server | MIT |
| [IAU Minor Planet Center](https://www.minorplanetcenter.net/) | Orbits of asteroids and comets | free with acknowledgement |
| [Hipparcos (ESA 1997)](https://www.cosmos.esa.int/web/hipparcos) | Star positions and magnitudes | free with attribution |
| [IAU Catalog of Star Names](https://www.pas.rochester.edu/~emamajek/WGSN/IAU-CSN.txt) | Star names | CC BY |
| [d3-celestial (Olaf Frohn)](https://github.com/ofrohn/d3-celestial) | Milky Way, star designations, constellation names | BSD 3-Clause |
| [Stellarium](https://github.com/Stellarium/stellarium) | Lines of the Western constellations (`constellationship.fab`) | GPL |
| [Stellarium Sky Cultures](https://github.com/Stellarium/stellarium-skycultures) | Constellations of nine other cultures | CC BY-SA |
| [OpenNGC (Mattia Verga)](https://github.com/mattiaverga/OpenNGC) | Messier, NGC and IC objects | CC BY-SA 4.0 |
| [IMO Meteor Shower Calendar](https://www.imo.net/) | Meteor showers | – |
| [SatNOGS DB](https://db.satnogs.org/) | Orbits of ISS, Tiangong and Hubble (fetched by the server) | CC BY-SA 4.0 |
| [CelesTrak](https://celestrak.org/) | Orbit data when SatNOGS has none | – |
| [Open-Meteo](https://open-meteo.com/) | Cloud cover, temperature, elevation (fetched by the browser) | CC BY 4.0 |
| [OpenStreetMap Nominatim](https://www.openstreetmap.org/copyright) | Place search (fetched by the browser) | ODbL |
| [Jean Meeus, Astronomical Algorithms](https://en.wikipedia.org/wiki/Jean_Meeus) | Method for Jupiter's moons | – |

The MIT licence of this repository covers the code; the data keeps the licences above.

## Attribution

This project was built with assistance from Windsurf (agentic AI coding assistant), GPT, Claude, Kimi, GLM, SWE and google-labs-jules[bot]. Babysitting by a human in a virtual environment.

This research has made use of data and/or services provided by the International Astronomical Union's Minor Planet Center. 

## Live Demo

You can try ASCII Sky online at: https://asciisky.eibrain.org/
When switching to a new location for the first time, calculations may take longer because asteroid and comet sky data for that location must be computed and cached first.

Registration & Accounts
The login and registration feature is a convenience option for this demo. The app can be used fully without logging in.

When you register, the following data is stored: username, password hash (no plain-text password) and optional user settings such as location, display settings (e.g. horizontal shift), simulated time, brightness filters, color theme and language. Without logging in, these settings are only stored locally in your browser (localStorage), not on the server.

Important: There is no password reset and no support for account recovery. If you forget your password, the account cannot be restored – simply create a new account instead.


## License

This repository is released under the [MIT License](LICENSE).
