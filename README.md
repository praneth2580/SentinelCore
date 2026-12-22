# 🛡️ SentinelCore

**Open-source. Offline-first. Always watching.**

SentinelCore is an open-source, self-hosted intelligent CCTV and Network Video Recorder (NVR) platform designed to bring video surveillance, local AI, face recognition, and real-time notifications together in one unified application.

Built with privacy, performance, and reliability in mind, SentinelCore aims to make intelligent surveillance accessible without depending on cloud AI services or expensive subscription-based platforms.

> *Your cameras. Your server. Your data. Your control.*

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
- Installable on Android and desktop.
- Real-time event updates.
- Push notifications.
- Recording and snapshot access.
- Face and camera management.

No separate mobile application is required initially.

### 🔔 Smart Notifications

Stay informed wherever you are.

- In-app notifications.
- Web Push notifications.
- Telegram bot integration.
- Person and face detection alerts.
- Camera offline/online alerts.
- Configurable notification rules.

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
├── scripts/                 download-models.sh: fetches the YOLOX person model
├── data/models/             Local AI models (not committed)
├── docker-compose.yml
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

1. **Download the person model:** run `scripts/download-models.sh`, then restart the AI engine. This fetches YOLOX-tiny, which is Apache-2.0 licensed.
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
- [ ] Next.js PWA implementation.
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
