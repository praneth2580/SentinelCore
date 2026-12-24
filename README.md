# 🛡️ SentinelCore

**Open-source. Offline-first. Always watching.**

SentinelCore is an open-source, self-hosted intelligent CCTV and Network Video Recorder (NVR) platform designed to bring video surveillance, local AI, face recognition, and real-time notifications together in one unified application.

Built with privacy, performance, and reliability in mind, SentinelCore aims to make intelligent surveillance accessible without depending on cloud AI services or expensive subscription-based platforms.

> *Your cameras. Your server. Your data. Your control.*

**Website:** [praneth2580.github.io/SentinelCore](https://praneth2580.github.io/SentinelCore/)

---

## ✨ Vision & Features

SentinelCore is being developed with the following capabilities in mind.

### 📹 Intelligent Video Surveillance

- Multi-camera live monitoring.
- RTSP and ONVIF camera integration.
- Continuous and event-based recording.
- Camera health monitoring.
- Recording playback and event timelines.
- Efficient video streaming with minimal transcoding.

### 🧠 Offline AI & Computer Vision

- Local face detection and recognition.
- Person and vehicle detection.
- Motion detection.
- Intelligent event classification.
- Locally stored face embeddings.
- Configurable AI processing and detection intervals.

> **Privacy first:** AI inference is designed to run entirely on your own hardware. No mandatory cloud AI APIs.

### 📱 Unified Web & Mobile Experience

One responsive, installable Progressive Web App (PWA), powered by Next.js.

- Desktop CCTV monitoring dashboard.
- Mobile-friendly camera monitoring.
- Installable on Android, iPhone, iPad and desktop.
- Real-time event updates.
- Push notifications.
- Recording and snapshot access.
- Face and camera management.

No separate mobile application is required initially.

### 🔔 Smart Notifications

Stay informed wherever you are.

- Phone notifications (Web Push), Telegram, ntfy and email, with the picture of what was seen.
- Person, motion and camera offline/online alerts.
- Each person picks their own cameras, hours and days.
- Alerts describe what the person wore; face images can be built from recordings (no automatic face recognition).

Internet connectivity is optional for external notifications. Local surveillance continues without it.

### 🔐 Privacy & Security

- Self-hosted architecture.
- Local video and event storage.
- Secure authentication.
- User types with custom rights and per-camera access; account expiry and an audit log.
- Multiple user support.
- Configurable recording retention.
- Secure remote access through VPN.

---

## 🏗️ Planned Technology Stack

| Component               | Technology              |
| ----------------------- | ----------------------- |
| Frontend                | Next.js, TypeScript     |
| UI                      | Tailwind CSS, shadcn/ui |
| Application             | Progressive Web App     |
| Backend                 | Node.js, Express.js     |
| Real-time communication | Socket.IO               |
| Database                | PostgreSQL              |
| Vector search           | pgvector                |
| Video streaming         | MediaMTX                |
| Video processing        | FFmpeg                  |
| AI processing           | Python, OpenCV          |
| AI inference            | ONNX Runtime            |
| Object detection        | YOLO-compatible models  |
| Deployment              | Docker Compose          |
| Operating system        | Linux                   |

Technology choices may evolve as development and performance testing progress.

---

## 🧩 Architecture Overview

```text
                IP CAMERAS
               RTSP / ONVIF
                    |
                    v
            SENTINELCORE SERVER
                    |
         +----------+----------+
         |                     |
         v                     v
    VIDEO ENGINE            AI ENGINE
    MediaMTX / FFmpeg       OpenCV / ONNX
         |                     |
         v                     v
    Recording Storage      Detection Events
         |                     |
         +----------+----------+
                    |
                    v
            APPLICATION BACKEND
            Node.js / Express
                    |
         +----------+----------+
         |          |          |
         v          v          v
     PostgreSQL  Socket.IO  Notifications
         |          |          |
         +----------+----------+
                    |
                    v
               NEXT.JS PWA
                    |
            +-------+-------+
            |               |
            v               v
         DESKTOP          MOBILE
         DASHBOARD        PWA APP
```

---

## 📁 Project Structure

```text
SentinelCore/
├── apps/
│   ├── web/                 Next.js PWA: live view, recordings, camera and user management
│   └── server/              Express + Socket.IO API: auth, cameras, events, MediaMTX sync
│       └── migrations/      SQL migrations, applied automatically on startup
├── services/
│   └── ai/                  Python AI engine: motion and YOLOX person detection, map tracking
│       └── tests/           Unit tests (python -m unittest discover -s tests)
├── infra/
│   └── mediamtx/            MediaMTX config: auth hook, WebRTC, recording, playback
├── packaging/               Go, no dependencies: installer, updater and release bundler
│   ├── cmd/sentinelcore-installer/   SentinelCore Setup (browser or terminal), every OS
│   ├── cmd/scmanager/       Updater in the stack, plus install/update/rollback steps
│   ├── cmd/scbundle/        Builds and signs releases, offline files and installers
│   └── docker/              Release images for the database, video server and updater
├── site/                    The landing page, published to GitHub Pages (plain HTML, CSS, JS)
├── scripts/                 download-models.sh: fetches the YOLOX person model
├── data/models/             Local AI models (not committed)
├── docker-compose.yml       Development and source installs
├── VERSION, CHANGELOG.md    The release version and its notes
└── .env.example
```

How the pieces talk to each other:

- **Browsers** only talk to the web app (port 3000). It forwards `/api`, including the Socket.IO connection, to the backend, so the session cookie stays first-party and the dashboard works from any LAN address. Live video is the one exception: it comes straight from MediaMTX over WebRTC.
- The **backend** owns the camera list. It pushes every enabled camera into **MediaMTX** through MediaMTX's API every 15 seconds, and reads back whether each stream is live. That is how camera online/offline status and the related events work.
- **MediaMTX** asks the backend to approve every request (`authMethod: http`). Browsers get a 12-hour media token per camera from `GET /api/cameras`. The AI engine and the backend use the internal account (`sentinel-internal` with `INTERNAL_API_TOKEN` as its password).
- The **AI engine** reads streams from MediaMTX and posts detections to `/internal/events`. The backend stores them and pushes them to dashboards.
- **The live map**: the AI engine detects people, projects where they stand onto the map using each camera's calibration, merges sightings from overlapping cameras, and posts positions about 5 times a second. The backend relays them to dashboards over Socket.IO and doesn't store them.
- **Recordings** are written by MediaMTX, per camera, in 10-minute fMP4 segments, and deleted after `RECORDING_RETENTION_DAYS`. The backend lists them and streams them to the Recordings page through MediaMTX's playback server.

## 👥 Users, User Types and Rights

Each user has one **user type**. A user type is a named set of rights plus the cameras it can see. Administrators manage both on the **Users** page.

| Right | Allows |
| --- | --- |
| Watch live video | The live camera grid |
| See events | The event feed, and event markers on recordings |
| See the live map | People moving on the map |
| Watch recordings | The Recordings page |
| Add, edit and delete cameras | The Cameras page |
| Calibrate cameras on the map | Placing cameras on the map |
| Change map settings | The map's centre, zoom and tiles |
| See the audit log | The Audit log page |

Starting user types:

| Type | Rights |
| --- | --- |
| **Administrator** | Built in and can't be edited. Has every right and every camera, and is the only type that can manage users and user types. |
| Operator | Watch and see everything; manage and calibrate cameras; change map settings |
| Viewer | Watch live video and recordings; see events and the map |

Administrators can edit Operator and Viewer, and add their own types, for example *Night guard* or *Front desk*.

**Camera access.** A user type sees either all cameras (including ones added later) or only the cameras it lists. The limit covers:

- live video (MediaMTX checks it on every connection);
- recordings;
- events;
- people on the map (a person is shown only if one of the type's cameras sees them).

**Accounts** have:

- a full name, email and phone (users can edit their own on the **Account** page);
- a *disabled* switch, which blocks sign-in and signs the user out at once;
- an optional expiry date, after which the user can't sign in.

The last active Administrator can't be disabled, expired, demoted or deleted.

**Audit log.** The audit log records:

- sign-ins, including failed and refused ones, sign-outs and password changes;
- every change to users, user types, cameras, calibrations and map settings;
- every recording that is watched.

Administrators, and any type given the right, can review it on the **Audit log** page. Entries are kept for `AUDIT_RETENTION_DAYS` (default 365).

The first Administrator is created on first start from `ADMIN_USERNAME` and `ADMIN_PASSWORD`.

- Passwords are hashed with scrypt.
- Sessions are httpOnly cookies, stored hashed in the database. Rights are re-checked on every request.
- Failed logins are limited to 10 per username per 15 minutes.
- Changing or resetting a password signs that user out on their other devices.

## 🚀 Getting Started

### Install with SentinelCore Setup (recommended)

SentinelCore runs in Docker, so first install [Docker Desktop](https://docs.docker.com/desktop/) (Windows, Mac) or [Docker Engine](https://docs.docker.com/engine/install/) (Linux). Then download SentinelCore Setup for your computer from the [latest release](https://github.com/praneth2580/SentinelCore/releases/latest):

| Computer | File |
|---|---|
| Windows | `SentinelCore-Setup-<version>-windows-x64.exe` (or `-arm64`) |
| Mac with Apple silicon / Intel | `SentinelCore-Setup-<version>-macos-apple-silicon.zip` / `-macos-intel.zip` |
| Linux PC | `sentinelcore-setup-<version>-linux-x64` (or `-arm64`) |
| Linux server or Raspberry Pi (64-bit) | `curl -fsSL https://github.com/praneth2580/SentinelCore/releases/latest/download/install.sh \| sh` |

Open it. Setup opens in your browser. It:

1. checks Docker;
2. asks for your Administrator account (ports are under "Ports and other settings");
3. starts SentinelCore;
4. adds a SentinelCore shortcut.

On a computer without a desktop it asks in the terminal instead. Run it again later to start, update or remove SentinelCore.

- **No internet on that computer:** put the offline file for it next to Setup, then open Setup. The offline file is `sentinelcore-<version>-linux-amd64.scbundle`, or `-linux-arm64` for ARM; Docker Desktop on Windows and Mac uses `linux-amd64` on Intel/AMD and `linux-arm64` on Apple silicon.
- **Windows and macOS warnings:** the setup programs aren't code-signed yet.
  - Windows SmartScreen: click **More info → Run anyway**.
  - macOS: right-click the app and choose **Open**, or allow it under **System Settings → Privacy & Security**.
- **Scripts:**

  ```bash
  SC_ADMIN_PASSWORD='…' ./sentinelcore-setup-<version>-linux-x64 install --yes --port 3000
  ./sentinelcore-setup-<version>-linux-x64 status | update | restart | uninstall [--remove-data]
  ```

### Updates

As Administrator, open **System** in the portal.

1. **Find the update.** SentinelCore checks GitHub once a day; you can turn that off. Or click **Check for updates**. On a computer without internet, upload the `.scbundle` offline file instead.
2. **Start it.** Read what's new, then click **Update**.

The updater then:

- backs up the database;
- switches every part of SentinelCore to the new version;
- checks that the new version runs.

If the new version doesn't start properly, it puts the previous version and its database back by itself. It keeps the last five database backups.

Every release is signed. The installer and the updater refuse any release, offline file or image that doesn't match the project's signing key.

Running Setup again offers **Update** too.

Copies installed from source with Docker Compose (below) are updated with `git pull` and `docker compose up -d --build`.

### Making a release

1. Set the new version in `VERSION`.
2. Describe it under a `## <version>` heading in `CHANGELOG.md`; that text becomes the notes shown before updating.
3. Push a tag:

   ```bash
   git tag v0.3.0 && git push origin v0.3.0
   ```

The [release workflow](.github/workflows/release.yml) then:

- builds the images for Intel/AMD and ARM and pushes them to `ghcr.io`;
- makes the offline files;
- builds the installers for every system;
- signs the release and publishes it on GitHub.

It needs the repository secret `SC_RELEASE_KEY`: the private key from `go run ./cmd/scbundle keygen` (in `packaging/`). The matching public key is `packaging/release.pub`, and it is built into the installer and updater. After the first release, make the `sentinelcore-*` packages public on GitHub.

To build a release on your own computer, for its platform only, with images kept in the local Docker:

```bash
cd packaging && go run ./cmd/scbundle build      # into release/<version>/
go run ./cmd/scbundle verify ../release/<version>/sentinelcore-<version>-linux-amd64.scbundle
```

### With Docker Compose

```bash
cp .env.example .env
# Edit .env: set INTERNAL_API_TOKEN (openssl rand -hex 32), POSTGRES_PASSWORD (also in DATABASE_URL),
# and ADMIN_PASSWORD (at least 10 characters).
docker compose up -d --build
```

Open http://localhost:3000 (or `http://<server-ip>:3000` from another device) and sign in as the admin. Then remove `ADMIN_PASSWORD` from `.env`.

For live video on other devices, put the server's LAN IP in `webrtcAdditionalHosts` in `infra/mediamtx/mediamtx.yml`.

### Local development

Run Postgres and MediaMTX in Docker and the apps on your machine:

```bash
npm install
# In .env, uncomment MEDIAMTX_AUTH_URL so MediaMTX can reach the backend on the host.
docker compose up -d postgres mediamtx
npm run dev:server          # http://localhost:4000 (applies migrations, creates the admin)
npm run dev:web             # http://localhost:3000

cd services/ai
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
set -a && . ../../.env && set +a && python -m sentinel_ai
```

### Adding a camera

As an operator or admin, open **Cameras** and fill in:

- **Name**, e.g. `Front door`.
- **Stream path**: a short id such as `front-door`. It can't be changed later.
- **Source URL**: the camera's RTSP URL, e.g. `rtsp://user:password@192.168.1.10:554/stream1`.
- **Record continuously**: tick to record this camera.

The backend configures MediaMTX within a few seconds, and the camera appears on the Live page.

To test without a camera, set the source URL to `publisher` and push a video file in:

```bash
ffmpeg -re -stream_loop -1 -i sample.mp4 -c copy -f rtsp \
  "rtsp://sentinel-internal:${INTERNAL_API_TOKEN}@localhost:8554/front-door"
```

### Recordings

Open **Recordings**, pick a camera and a day, then click the timeline to play from that moment:

- Green bars are recorded time.
- Yellow ticks are events; clicking one plays from 10 seconds before it.
- Playback carries on into the next 10-minute chunk automatically.

Browsers can't play H.265 everywhere, so set cameras to H.264 for reliable playback.

### Live movement map

The **Map** page shows people moving across a real-world map in real time, as anonymous dots with short trails.

**Setting it up:**

1. **Download the models:** run `scripts/download-models.sh` (the YOLOX-tiny person model, Apache-2.0) and `scripts/download-models.sh face` (the YuNet face model, MIT), then rebuild or restart the AI engine.
2. **Set the site location:** as an operator, open **Map**, zoom to your property, and click **Use this view as the site location**.
3. **Calibrate each camera:** on **Cameras**, click **Calibrate on map** for a camera, then:
   - Click a spot on the ground in the snapshot, then the same spot on the map. Repeat for at least 4 pairs, spread across the area people walk in.
   - Use flat-ground landmarks you can find on both: path corners, kerb ends, drain covers, the bases of posts.
   - Hover over the snapshot to check: a green dot shows where that spot lands on the map. Each pair also shows how many metres off it is; under 1 m is good.
   - Optionally place the camera's position, for the camera icon on the map.
4. **Save.** The AI engine picks the calibration up within about 15 seconds.

**How it works:**

- **Where someone stands:** the AI engine takes the middle of the bottom edge of each person's box, i.e. their feet. A homography computed from your point pairs turns that image point into a position on the map.
- **Merging cameras:** sightings from different cameras that land within 1.5 m of each other count as one person. A tracker smooths positions and estimates speed and heading. It hides one-off false detections and drops people not seen for 2.5 seconds.
- **No identities:** tracks are matched by position only. Someone who crosses a blind spot between cameras comes back as a new dot. Nothing about what people look like is used.
- **Nothing stored:** positions are relayed live and never saved.

**Things to know:**

- **Ground assumption:** positions assume people walk on the flat ground you calibrated. Stairs, slopes and raised areas come out wrong.
- **Accuracy:** a few hundred milliseconds behind live, and usually within about a metre near the calibration points. It gets worse towards the far edges of a camera's view.
- **CPU load:** each camera is analysed twice a second. On a CPU, 8 cameras with YOLOX-tiny is roughly the limit. If the CPU struggles, raise `DETECTION_INTERVAL_SECONDS` or use `yolox_nano`.
- **Map tiles need the internet:** by default the map uses OpenStreetMap's public tiles, which reveals the area you're viewing to their servers. To stay offline, run your own tile server and set its URL under **Map settings**. Tracking itself never needs the internet.

### Alerts

Each person chooses their own alerts on the **Alerts** page:

- **What:** people, motion, and cameras going offline or coming back.
- **Which cameras:** every camera they can see, or only the ones they pick. Alerts never cover cameras outside their user type.
- **When I'm awake:** any time, or waking hours (several, with their own days). Alerts outside them wait and come as one message when waking hours start; urgent ones can still wake them. They can also pause alerts for a while.
- **Where I am:** worked out from the portal being open on the site's Wi-Fi or (optionally, while the app is open) the phone's location; or set as on duty or away. Nearby people are told first; if nobody taps **I'm on it** within the Administrator's wait (default 2 minutes), everyone is told.
- **How often:** at most one alert per camera and kind every few minutes, so a busy scene doesn't flood their phone.

Alerts can arrive four ways. Person alerts include the picture, with the person boxed:

| Way | Setup | Notes |
| --- | --- | --- |
| Phone notifications | None. Each person taps "Turn on for this device" | Needs the portal opened over HTTPS (e.g. the Tailscale address). On iPhone, add SentinelCore to the Home Screen first. |
| Telegram | The Administrator creates a bot with @BotFather and pastes its token under **Alerts → Channels**. Each person then taps "Connect Telegram" | No public address needed: the server asks Telegram for new messages. |
| ntfy | None for ntfy.sh; or enter your own ntfy server | Each person gets a hard-to-guess topic to subscribe to in the ntfy app. Anyone who knows a topic name can read it. |
| Email | The Administrator enters an email account (SMTP) under **Alerts → Channels** | Goes to the address on each person's profile. For Gmail, use an app password. |

Set **Portal address** under **Alerts → Channels**, so tapping an alert opens the recording at that moment.

Alerts need the internet to reach phones. Without it, detection, recording and the activity log keep working locally.

### What people wore

Where the AI engine follows people, it notes what each person looked like: the colour of their top and bottoms, bags, suitcases and umbrellas they carried, and, on cameras placed on the map, a height band and rough build. Only what can be seen is noted; nothing about skin, age or gender is kept, and descriptions never trigger alerts on their own. Person alerts say what the person wore ("Dark blue top, black bottoms, backpack").

The **People** page searches these sightings by day, camera, colours, bags and height, and shows others who looked the same within 12 hours. It needs the right **Search people by what they wore and carried**. Every search is written to the audit log. Sightings are deleted after 14 days by default; an Administrator can change that, or switch appearance memory off, on the same page.

#### AI descriptions of clothes

With a vision AI model set up, each person is also described once, from their clearest picture: the kind of top (T-shirt, shirt, hoodie, jacket, kurta, saree…) and any print, logo, stripes or checks; the kind of bottoms (jeans, trousers, shorts…); a cap, helmet, hat or hood; whether the face is covered; shoes; and more carried items (phone, plastic bag, parcel, tool). The model may only answer from these fixed lists, so nothing else is stored, whatever it writes. The People page can then search for "black hoodie, face covered" and shows "black T-shirt with a print, dark blue jeans, cap, sports shoes".

- **Local model (suggested):** an optional Ollama service runs the model on the same computer, so pictures never leave it (its cloud models are switched off). Start it with `docker compose --profile local-ai up -d ollama` (an installed copy needs `docker pull ollama/ollama` first, about 9 GB), then on **People > AI descriptions** choose **Download the model**. The default, Qwen3-VL 2B Instruct (Apache 2.0, about 2 GB), is asked for one plain sentence about the person's clothes; only listed words are taken from it, and bottoms and shoes are ignored when the picture shows no legs. On an ordinary 4-core computer a person takes about 70 s with 2 cores, 50 s with 3 and 40 s with 4 (`LOCAL_AI_CPUS`; the installer sets all cores but one), plus about 2 minutes for the first one while the model loads. That is fine for a gate in the background: people in alerts go first, and when more than 30 are waiting the oldest ordinary ones keep just their colours. Qwen3-VL 4B Instruct is more accurate and needs about 8 GB of memory. Any Ollama on your network works too: enter its address.
- **External service (optional):** add an API key for OpenAI, OpenRouter or any OpenAI-compatible service. It is used only when the local model is off, can't be reached, is too slow for the computer, or couldn't answer; once per person at most, people in alerts first, within a daily limit (default 50). Only a small picture of the person is sent, with their face blurred first, at the service's low-detail setting. The key is stored encrypted and never shown again.

The AI page shows whether descriptions are on and how long each takes. Alerts go out straight away with the colours; the fuller description is added to the sighting a little later.

### Face images

On a recording (pause where the person is in view) or an alert's picture, choose **Build face image** and draw a box around the person. The AI engine follows them through the 16 seconds around that moment, finds their face in each frame, and keeps:

- the best real frames, unchanged, with their times and a quality score: these are the evidence;
- one image merged from the good frames, lined up on one another. It is steadier than one frame but adds no detail.

If there's no usable face (turned away, covered, too small or too dark), it says why instead of guessing. Download the result as images or a PDF. It needs the face model (`scripts/download-models.sh face`, MIT licensed) and the right **Build face images from recordings**, which only Administrators have unless given. Every build, view and download is written to the audit log, and face images are deleted with the sightings unless an Administrator keeps one. A camera at face height near the gate gives far better faces than one high on a wall.

**Event pictures:** the picture saved with each detection is shown next to it under Activity and Recordings. Pictures are kept for `SNAPSHOT_RETENTION_DAYS` (default 30); the events stay after that.

### Install as an app

SentinelCore is a Progressive Web App: install it and it opens in its own window, or full screen on a phone, with its own icon.

- **Android, and Chrome or Edge on a computer:** the Overview offers **Install**. The browser's menu also has it.
- **iPhone and iPad:** in Safari, tap **Share**, then **Add to Home Screen**. On iPhone this is also what allows phone notifications.
- **Any time:** see **Account → App**.

Browsers install only from a secure address, so this works:

- from `http://localhost` on the PC itself;
- from the HTTPS Tailscale address (see [Access from anywhere](#access-from-anywhere-tailscale)).

It doesn't work from `http://<lan-ip>:3001`.

What it keeps on the device:

- Only the app's own code, the icons and a "can't reach SentinelCore" page.
- Never camera pictures, video, recordings or any other data. `/api` and `/media` always go to the server.
- When the PC is off or Tailscale is disconnected, the app explains which, and reopens by itself once the server answers.

### Ports

| Port | Service | Exposed to |
| --- | --- | --- |
| 3000 (`WEB_PORT`) | Web app, with the API at `/api` and the live player at `/media` | Network |
| 8554 | MediaMTX RTSP (login required) | Network |
| 8189/udp | Live video (WebRTC media) | Network |
| 8889 | MediaMTX WebRTC player and signalling (the web app proxies it) | This machine only |
| 4000 | Backend | This machine only |
| 9996, 9997 | MediaMTX playback and control API | This machine only |
| 5432 | PostgreSQL | This machine only |

### Access from anywhere (Tailscale)

Reach the portal from your phone or laptop anywhere, without a static IP and without opening router ports. [Tailscale](https://tailscale.com) connects your devices into a private network; nothing is exposed to the public internet.

1. On the SentinelCore PC:

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up                      # sign in
   sudo tailscale set --operator=$USER    # lets the script below configure Tailscale
   ```

2. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS certificates**.
3. From this repository, with SentinelCore running:

   ```bash
   ./scripts/remote-access.sh
   ```

   The script:

   - tells MediaMTX this PC's addresses (`MEDIA_HOSTS` in `.env`), so live video reaches remote devices;
   - serves the portal at `https://<pc-name>.<tailnet>.ts.net`;
   - prints that address.

4. Install the Tailscale app on each phone or laptop and sign in with the same account. To let someone else in, share the PC with them from the admin console.

How it fits together:

- The web app forwards `/api` to the backend and `/media` to MediaMTX, so a browser only ever talks to one address.
- Live video then flows directly over Tailscale (UDP 8189).
- Docker restarts SentinelCore after a reboot, and Tailscale starts on its own.
- Run the script again if the PC's LAN address changes.
- From the HTTPS address you can install SentinelCore as an app on your phone.

---

## 🖥️ Deployment Goals

The initial deployment target is a dedicated Linux PC.

| Resource         | Initial Target        |
| ---------------- | --------------------- |
| Cameras          | Up to 8               |
| Operating system | Ubuntu Server LTS     |
| Architecture     | Self-hosted           |
| Deployment       | Docker Compose        |
| Storage          | Local filesystem      |
| Database         | Local PostgreSQL      |
| AI processing    | Local CPU initially   |

Hardware requirements will be finalized through real-world performance benchmarks.

---

## 🌐 Offline-First Philosophy

SentinelCore is designed to remain operational without an internet connection.

| Functionality          | Internet required?                   |
| ---------------------- | ------------------------------------ |
| Camera monitoring      | No                                   |
| Video recording        | No                                   |
| Face detection         | No                                   |
| Face recognition       | No                                   |
| Object detection       | No                                   |
| Event storage          | No                                   |
| Local dashboard        | No                                   |
| Telegram notifications | Yes                                  |
| Remote access          | Yes, through configured connectivity |
| Software updates       | Yes                                  |

AI models and required dependencies will be downloaded during installation or updates, not during normal inference.

---

## 🗺️ Development Roadmap

SentinelCore is currently in its planning and architecture stage.

- [ ] OpenDVR codebase audit.
- [ ] Core architecture and infrastructure.
- [ ] Linux server deployment.
- [ ] RTSP camera integration.
- [ ] Multi-camera live dashboard.
- [x] Next.js PWA implementation.
- [ ] PostgreSQL integration.
- [ ] Local video recording and playback.
- [ ] Offline face detection and recognition.
- [ ] Local object detection.
- [ ] Event management.
- [ ] Telegram notifications.
- [ ] Web Push notifications.
- [ ] Multi-user authentication and permissions.
- [ ] Secure remote access.
- [ ] Eight-camera performance benchmarking.
- [ ] Production-ready installation and documentation.

Features will be marked complete only after implementation and testing.

---

## 🔒 Security & Privacy

SentinelCore is intended for authorized surveillance deployments.

- Use cameras only where you have appropriate authorization.
- Secure enrolled face data and camera credentials.
- Avoid exposing RTSP streams directly to the public internet.
- Use VPN-based remote access.
- Apply appropriate retention and deletion policies.
- Require authorized users to manage face enrollment.
- Movement tracks on the live map are anonymous, matched by position only, and never stored.

---

## 🤝 Contributing

Contributions, ideas, bug reports, and technical discussions are welcome.

As the project develops, contribution guidelines and development documentation will be added.

If you are interested in local AI, computer vision, video processing, self-hosted infrastructure, or privacy-focused software, you're welcome to contribute.

---

## 📜 License

**License:** To be determined.

The project builds on the existing OpenDVR codebase. Its original license, third-party dependencies, model licenses, and redistribution requirements will be reviewed before selecting and publishing SentinelCore's licensing terms.

---

<p align="center">
  <strong>SentinelCore</strong><br>
  <em>Intelligent surveillance. Without cloud dependency.</em>
</p>
