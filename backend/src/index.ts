import "dotenv/config";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { createAliveServer } from "./server.js";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

const db = openDb(config.dbPath);
const { httpServer, coordinator } = createAliveServer({ db, log });

if (config.smsProvider) log(`OTPs are sent by SMS through ${config.smsProvider}`);
else log("No SMS gateway (SMS_PROVIDER): OTPs are not sent by SMS");
if (config.otpDevCodes) log("OTP codes are returned in responses and printed here (development; OTP_DEV_CODES=false turns this off)");
if (!config.adminKey) log("ADMIN_KEY is not set: the admin routes to approve drivers are off");
if (config.autoApproveS > 0) log(`new drivers are approved automatically after ${config.autoApproveS} s (AUTO_APPROVE_S)`);

setInterval(() => coordinator.tick(Date.now()), config.tickMs);

httpServer.listen(config.port, () => {
  log(`ALIVE backend listening on http://localhost:${config.port}`);
});
