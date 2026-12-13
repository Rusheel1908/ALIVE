# ALIVE: A Green Corridor for Ambulances

> **The ambulance never has to stop at a red signal.**

In a congested area, an ambulance can lose minutes at every traffic signal, and in an emergency
every minute counts. ALIVE turns each signal on the ambulance's route green just before it arrives,
then hands the signal back to normal traffic once the ambulance has passed.

**On the demo route: 20 minutes without ALIVE, 7 minutes with it, 13 minutes saved.**
These timings are illustrative, not measured.

---

## How it works

```mermaid
flowchart LR
    A["Driver app<br/>GPS every 2–3 s"] -->|live position| S["ALIVE server"]
    S -->|route and signals| B["Dr Darwin Brain<br/>ETAs and relay plan"]
    S -->|"turn green in X s"| L1["Signal 1<br/>LoRa module"]
    L1 -->|"ambulance coming"| L2["Signal 2"]
    L2 -->|"ambulance coming"| L3["Signal 3 …"]
    C["Junction camera"] -->|photo| E["Dr Darwin Eye<br/>is it an ambulance?"]
    E -->|passed| S
```

1. **The driver picks a hospital.** The app finds the fastest route and every traffic signal on it,
   then sends the ambulance's GPS position to the server every 2 to 3 seconds.
2. **The server times each green.** From the live position and speed, it works out when the
   ambulance will reach each signal and tells it: *"turn green in X seconds"*.
3. **Signals pass the message on over LoRa.** Each signal tells the next one an ambulance is coming,
   so the route keeps clearing even if the phone loses its internet.
4. **A camera confirms the passage.** **Dr Darwin Eye** checks that it really is an ambulance, and
   the signal goes back to its normal cycle. If the ambulance never arrives, the signal returns to
   normal on its own after twice the expected time.

Every AI in the system is called **Dr Darwin**: the **Brain** plans and times, and the **Eye** sees.

---

## What is in this repository

This is a working **software prototype**. The app, server, AI services and demo are real code; the
hardware at the junctions is simulated.

| Part | Status |
|---|---|
| Driver app: sign-in, hospital choice, route and signals, live trip, trip history, English and ಕನ್ನಡ | ✅ Built |
| Server: accounts, live trips, signal timing, LoRa relay, trip records, time saved | ✅ Built |
| Dr Darwin Brain: arrival times, relay plan, offline rerouting | ✅ Built |
| Dr Darwin Eye: ambulance detection from photo, roof lights and siren | ✅ Built and trained |
| Demo control room: scenarios, live controls, server dashboard, comparison | ✅ Built |
| LoRa modules and traffic signal controllers | 🟡 Simulated |
| Link to the 108 emergency service | ⬜ Not in this prototype: the driver starts the trip in the app |
| Cameras in heavy rain or with a dusty lens | ⬜ Planned for a later version |

---

## Repository layout

| Folder | What is in it |
|---|---|
| [`frontend/`](frontend/) | Driver app (React and MapLibre) and the demo control room |
| [`backend/`](backend/) | ALIVE server (Node, Express, Socket.IO, SQLite): accounts, trips, signal coordination, demo engine |
| [`dr-darwin/brain/`](dr-darwin/brain/) | Dr Darwin Brain (Python, FastAPI): arrival times, LoRa relay plan, offline rerouting |
| [`dr-darwin/eye/`](dr-darwin/eye/) | Dr Darwin Eye (Python, FastAPI, YOLO): is there really an ambulance? |
| [`eye-demo/`](eye-demo/) | Stand-alone page to try Dr Darwin Eye on any photo, offline |
| [`docs/`](docs/) | [Demo rehearsal checklist](docs/DEMO_REHEARSAL.md) |

---

## Getting started

### With Docker

Runs everything with one command:

```bash
ADMIN_KEY=choose-a-key docker compose up --build
```

| Service | Address |
|---|---|
| Driver app | http://localhost:5173 |
| Control room | http://localhost:5173/?control |
| Server | http://localhost:4000 |
| Dr Darwin Eye | http://localhost:8000 |
| Dr Darwin Brain | http://localhost:8100 |

### For development

You need **Node 22.13 or newer** (the server uses Node's built-in SQLite) and, for the Dr Darwin
services, **Python 3.12**.

```bash
# Server: copy backend/.env.example to backend/.env and set ADMIN_KEY first
cd backend
npm install
npm run dev          # http://localhost:4000

# App and control room, in a second terminal
cd frontend
npm install
npm run dev          # http://localhost:5173
```

Dr Darwin Brain and Eye are optional. Without the Brain, the server uses its own simple timing;
without the Eye, a signal counts as passed from the ambulance's GPS. To run them, see the setup
notes at the top of each `requirements.txt`.

---

## Running the demo

Everything in the demo is **simulated** on a fixed demo route in Bengaluru, from Koramangala BDA
Complex to Sagar Hospitals. Its 5 signals are demo points, and ALIVE is not connected to them.

**The control room** is the server's view of the demo, for the presenter's screen. Open
http://localhost:5173/?control and enter the server's `ADMIN_KEY`. It is the same address as the
driver app with `?control` added, and the driver app never shows any of it.

| Scenario | What the audience sees | Story time |
|---|---|---|
| Without ALIVE | The ambulance waits at every red signal | 20 min |
| With ALIVE | Every signal green before the ambulance reaches it | 7 min |
| Signal 03 failure | Its neighbours report it, the server takes it out of the plan, and it rejoins after checks | 9 min |
| Driver loses internet | Position estimated with falling confidence; signals carry on over LoRa | 7 min 28 s |

With ALIVE plays in about 30 seconds at normal speed. On top of the scenarios, **live controls**
let the presenter fail and restore Signal 03, cut and restore the phone's internet, or complete the
trip at any moment. The **Comparison** button shows Without ALIVE against With ALIVE full screen.

**Demo login:** start the server with `DEMO_DRIVER=true` and sign in as `DEMO001` with PIN `1234`.

**Dr Darwin Eye on its own:** double-click [`eye-demo/start.bat`](eye-demo/start.bat), then drop in
any photo. It needs a one-time setup with internet, and then runs offline.

**The 3D hardware simulation** shows the same demo as an engineering diagram: the server, the five
junction controllers, the LoRa network, the junction cameras and Dr Darwin Eye, solar power, the
GPS input and the signal outputs, as separate 3D blocks with packets and power flowing between
them. Run it next to the server and open it with the same `ADMIN_KEY`:

```bash
cd frontend
npm run dev:hardware   # http://localhost:5181/?hardware
```

Drag to rotate, scroll to zoom, right-drag to pan, click a block to inspect it and double-click to
focus it. Clicking a junction opens its controller in an exploded view of its eight modules. The
view has the same scenario, start, pause, reset and Signal 03 controls as the control room, and
it only shows what the demo engine does: the server works out the hardware state from the running
scenario (`backend/src/demoHardware.ts`). LoRa time on air uses Semtech's formula, and the solar
model uses PVGIS irradiance for Bengaluru. The radio, camera and power figures are illustrative,
not the specifications of real parts.

The full stage script, timings and the invalid-login demo are in the
[demo rehearsal checklist](docs/DEMO_REHEARSAL.md).

---

## Tests

```bash
cd backend && npm test                     # server and demo engine
cd dr-darwin/brain && python -m pytest     # Dr Darwin Brain
```

The demo scenarios are tested to play out the same way on every run, and after a reset. So is the
hardware model: LoRa time on air, path loss, packet routing, camera timing, the solar day, and
Signal 03 failing and coming back.

---

## Configuration

The server reads its settings from `backend/.env`. [`backend/.env.example`](backend/.env.example)
lists every option with a note. The main ones are:

| Setting | What it does |
|---|---|
| `ADMIN_KEY` | Opens the control room and the admin routes. Empty: both off |
| `DEMO_DRIVER` | `true` creates the approved demo driver `DEMO001` (never in production) |
| `EYE_URL` | Where Dr Darwin Eye runs (default `http://localhost:8000`) |
| `HARDWARE_ORIGIN` | The address of the 3D hardware simulation view, allowed to call the server (default `http://localhost:5181`) |
| `BRAIN_URL` | Where Dr Darwin Brain runs. Empty: not used, the server times signals itself |
| `SMS_PROVIDER` | `msg91` or `twilio` to send real OTPs. Empty: codes are shown on screen for development |

---

## Team

Built by **Prajwal** and **Rusheel**, who split the work equally.
