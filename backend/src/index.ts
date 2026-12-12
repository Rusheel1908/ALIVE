import "dotenv/config";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { seedDemoDriver } from "./demoDriver.js";
import type { Log } from "./liveLog.js";
import { createAliveServer } from "./server.js";

const print: Log = (text, kind = "system") => console.log(`${new Date().toISOString()} [${kind}] ${text}`);

const db = openDb(config.dbPath);
await seedDemoDriver(db, { enabled: config.demoDriver, pin: config.demoDriverPin, production: process.env.NODE_ENV === "production" }, print);
const { httpServer, coordinator } = createAliveServer({ db, log: print });

if (config.smsProvider) print(`OTPs are sent by SMS through ${config.smsProvider}`);
else print("No SMS gateway (SMS_PROVIDER): OTPs are not sent by SMS");
if (config.otpDevCodes) print("OTP codes are returned in responses and printed here (development; OTP_DEV_CODES=false turns this off)");
if (!config.adminKey) print("ADMIN_KEY is not set: admin routes and the control room are off");
if (config.autoApproveS > 0) print(`new drivers are approved automatically after ${config.autoApproveS} s (AUTO_APPROVE_S)`);

setInterval(() => coordinator.tick(Date.now()), config.tickMs);

httpServer.listen(config.port, () => {
  print(`ALIVE backend listening on http://localhost:${config.port}`);
});
