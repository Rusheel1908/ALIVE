# ALIVE: A Green Corridor for Ambulances

ALIVE clears the whole route ahead of an ambulance automatically. The driver starts a trip on a phone app. The server works out the route and the traffic signals on it, and alerts the first signal. The signals then pass the alert to each other over LoRa radio, so it keeps working without internet. Each signal turns green just before the ambulance arrives. A camera confirms the ambulance has passed, and the signal goes back to normal. If the ambulance never arrives, a 2× timeout returns the signal to normal by itself.

This repository holds a **software-only simulation** of the system for the demo.

## Structure

| Folder | What's in it | Owner |
|---|---|---|
| [`frontend/`](frontend/) | 3D city simulation, driver app screens, network switch, live log, explainer website | Shreyas |
| [`backend/`](backend/) | Server (login, trips, routes), live GPS connection, junction logic, simulated LoRa relay, failure cases, demo controls | Rusheel |

## Status

Early setup. The tech stack and the message format between the front end and back end are still to be decided.
