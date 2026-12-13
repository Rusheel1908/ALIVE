# Demo rehearsal checklist

## Before the session

- [ ] Start the backend with the demo account: `DEMO_DRIVER=true npm run dev` in `backend/`
      (or set `DEMO_DRIVER=true` in `backend/.env`). The log must show
      `demo driver DEMO001 created and approved` or `demo driver DEMO001 already exists`.
- [ ] Start the frontend with `npm run dev` in `frontend/` on **http://localhost:5173**. The backend
      only accepts that origin (`CLIENT_ORIGIN`). Vite moves to another port if 5173 is taken, so close
      any other dev server first.
- [ ] Sign in once with `DEMO001` / `1234`, then sign out. This also clears any earlier wrong-PIN count.

`DEMO_DRIVER` is ignored when `NODE_ENV=production`, which includes the backend Docker image. For the
demo, run the backend with `npm run dev`.

## Demo 03: invalid login

- [ ] **Never enter more than 2 wrong PINs in a row on stage.** Five wrong PINs in a row lock the
      account for 5 minutes (`LOGIN_MAX_ATTEMPTS=5`, `LOGIN_LOCK_S=300`). A successful login resets the
      count. Restarting the backend does **not** unlock the account.
- [ ] A wrong employee ID does not count towards any lock, so use a wrong ID for the first failure.
- [ ] If the account does lock, wait out the lock, or restart the backend with a lower
      `LOGIN_LOCK_S`, which only affects new locks.

### Script

1. Type employee ID `WRONG42`, PIN `1234`, tap **Sign in**. Audience sees: "Employee ID or PIN is incorrect." under the PIN field. Still on the login screen.
2. Point out that the ID is still filled in, the PIN is empty and the cursor is in the PIN field. The message does not say whether the ID exists.
3. Replace the ID with `DEMO001`, type PIN `9999`, tap **Sign in**. Audience sees the **same** message, so a real ID with a wrong PIN looks identical to an unknown ID.
4. The ID `DEMO001` stays filled in and the cursor is back in the empty PIN field, ready for another attempt.
5. Type PIN `1234`, tap **Sign in**. Audience sees the login succeed and the dashboard open for Demo Driver (Victoria Hospital).
6. Recap: 2 failures, both with the same message, no hint about which part was wrong, and a normal sign-in right after.

## Demo scenarios (control room)

Everything in these scenarios is simulated on the shared demo route (Koramangala BDA Complex to
Sagar Hospitals). The 5 signals are demo points: ALIVE is not connected to them, and the timings
are illustrative.

- [ ] Start the backend with an admin key: `ADMIN_KEY=<key> npm run dev` in `backend/`.
- [ ] Open the frontend with `?control` (http://localhost:5173/?control) and enter the admin key.
- [ ] In the **Presenter** card, pick one of the 4 scenarios and press **Start**. **Pause**,
      **Resume**, **Reset** (same scenario from the start, clean state) and **Stop** work at any time.
      **Speed** (×0.5 to ×4) changes how fast story time runs, straight away and without changing
      what happens.

| Scenario | Journey (story time) | At ×1 (14× story speed) |
|---|---|---|
| 01 Without ALIVE: red waits of 3, 4, 2, 3 and 2 min | 20 min | about 86 s |
| 02 With ALIVE | 7 min | 30 s |
| 03 Signal 03 failure | 9 min | about 39 s |
| 04 Driver loses internet | 7 min 28 s | about 32 s |

Scenario 01 runs for about 86 s at ×1: pick ×2 or ×4 for it if that is too long.

The **Comparison** button shows Without ALIVE against With ALIVE full screen: 20 min against 7 min,
13 min saved. Esc closes it.

### Live controls

In any ALIVE scenario (not Without ALIVE), these act on the running demo from that moment on.
What has already happened stays as it was.

- **Signal 03 fail** stops Signal 03's controller now. **Signal 03 restore** brings it back, and
  it rejoins the plan only after its checks pass. Fail is refused once the ambulance is past
  Signal 03.
- **Net off** cuts the phone's internet now: the position becomes the server's estimate and its
  confidence starts falling. **Net on** brings GPS back and recalculates the arrival times.
- **Complete trip** ends the run now: everything still to come happens at once.

Signal 03 fail and Net off work once per run. Press **Reset** to use them again. If a control does
not apply at that moment, the panel says why.

### What the audience sees

- **Signal 03 failure.** At 1:30, Signal 03's controller stops sending heartbeats: it goes quiet on
  the map, and its last heartbeat ages in the dashboard's **Signal health** table.
  Signals 04 and 02 report it silent over LoRa, so it turns *Suspected*. About 15 s later it is
  confirmed *Out of plan*, Dr Darwin Brain is told, and the green plan and LoRa relay skip it
  (S02 → S04) in the **Signal network** card. **Failure reports** show who reported it (S04, then
  S02). The ambulance stops at Signal 03 and crosses with caution. Signal 03 is back at 7:00, is
  *Checking* while it sends 3 heartbeats in a row heard by both neighbours, and only then returns
  to the plan at 7:12. Its failure reports then show as cleared.
- **Driver loses internet.** Between Signals 02 and 03 the phone goes offline. The faded marker is
  the server's estimated position, which runs ahead of the slower ambulance, and its circle grows as
  the confidence falls. Signal 03's green is still asked over LoRa (confidence 93%). Confidence falls below 50% at 46 s, so Signal 04's green is *withheld*.
  When the phone is back, the log shows how far off the estimate was (about 217 m) and the
  recalculated arrival times. Signal 04's green is then asked in time.

If `BRAIN_URL` is set, the real Dr Darwin Brain is also sent each replan. The demo does not wait for
it and plays the same with or without it.
