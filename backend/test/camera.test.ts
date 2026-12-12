import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { openDb } from "../src/db.js";
import { createAliveServer } from "../src/server.js";

const listen = (s: ReturnType<typeof createServer>) =>
  new Promise<string>((r) => s.listen(0, () => r(`http://localhost:${(s.address() as AddressInfo).port}`)));

/** A stand-in for Dr Darwin Eye: says "ambulance" unless the junction name contains "van". */
function fakeEye() {
  const seen: { type: string; size: number }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("latin1");
      seen.push({ type: req.headers["content-type"] ?? "", size: body.length });
      const junction = /name="junction"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "";
      const ambulance = !junction.includes("van");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ junction, ambulance, confidence: ambulance ? 0.93 : 0.41, label: ambulance ? "ambulance" : "eeco", vehicles: [], clues: {} }));
    });
  });
  return { server, seen };
}

test("camera frames go to the eye; a real ambulance confirms the passage, a lookalike does not", async (t) => {
  const eye = fakeEye();
  const eyeUrl = await listen(eye.server);
  const alive = createAliveServer({ db: openDb(":memory:"), log: () => {}, eyeUrl });
  const base = await listen(alive.httpServer);
  t.after(() => {
    alive.httpServer.close();
    eye.server.close();
  });

  const sig = (id: string, m: number) => ({ id, name: id, location: { lat: 12.97, lng: 77.59 }, distanceAlongM: m });
  alive.coordinator.startTrip("d1", "T1", [sig("osm-1", 500), sig("osm-van", 900)], Date.now());

  const send = (junction: string) => {
    const form = new FormData();
    form.set("junction", junction);
    form.set("image", new Blob([new Uint8Array(2048)], { type: "image/jpeg" }), "frame.jpg");
    return fetch(`${base}/api/camera/check?tripId=T1`, { method: "POST", body: form }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  };

  const yes = await send("osm-1");
  assert.deepEqual([yes.status, yes.body.ambulance, yes.body.matched], [200, true, true]);
  assert.ok(eye.seen[0].type.startsWith("multipart/form-data") && eye.seen[0].size > 2048, "the upload reached the eye unchanged");
  const s1 = alive.coordinator.trips()[0].signals.find((s) => s.id === "osm-1")!;
  assert.deepEqual([s1.state, s1.verified, s1.source], ["passed", true, "camera"]);

  const no = await send("osm-van");
  assert.deepEqual([no.body.ambulance, no.body.matched], [false, false]);
  assert.notEqual(alive.coordinator.trips()[0].signals.find((s) => s.id === "osm-van")!.state, "passed");

  const bad = await fetch(`${base}/api/camera/check`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(bad.status, 400);
});

test("camera check answers 502 when the eye cannot be reached", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), log: () => {}, eyeUrl: "http://127.0.0.1:9" });
  const base = await listen(alive.httpServer);
  t.after(() => alive.httpServer.close());
  const form = new FormData();
  form.set("junction", "osm-1");
  form.set("image", new Blob([new Uint8Array(10)]), "f.jpg");
  const res = await fetch(`${base}/api/camera/check`, { method: "POST", body: form });
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as any).error, "eye_unavailable");
});
