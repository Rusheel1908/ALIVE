import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthService, type AuthOptions } from "../src/auth.js";
import { openDb } from "../src/db.js";
import { Msg91Sender, smsSenderFromConfig, TwilioSender, type SmsOptions, type SmsSender } from "../src/sms.js";

const base: SmsOptions = {
  smsProvider: "",
  smsTimeoutMs: 1_000,
  msg91AuthKey: "",
  msg91TemplateId: "",
  msg91OtpVar: "otp",
  twilioAccountSid: "",
  twilioAuthToken: "",
  twilioFrom: "",
};

type Call = { url: string; init: RequestInit };
function fakeFetch(answer: () => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return answer();
  }) as typeof fetch;
  return { fn, calls };
}

test("MSG91: sends the code to the DLT template for +91 numbers, and reports refusals", async () => {
  const ok = fakeFetch(() => Response.json({ type: "success", message: "3a6b" }));
  await new Msg91Sender({ ...base, msg91AuthKey: "key", msg91TemplateId: "tpl" }, ok.fn).sendOtp("9876543210", "123456");
  assert.equal(ok.calls[0].url, "https://control.msg91.com/api/v5/flow");
  assert.equal((ok.calls[0].init.headers as Record<string, string>).authkey, "key");
  assert.deepEqual(JSON.parse(String(ok.calls[0].init.body)), { template_id: "tpl", short_url: "0", recipients: [{ mobiles: "919876543210", otp: "123456" }] });

  const refused = fakeFetch(() => Response.json({ type: "error", message: "Invalid template" }));
  await assert.rejects(new Msg91Sender({ ...base, msg91AuthKey: "k", msg91TemplateId: "t" }, refused.fn).sendOtp("9876543210", "1"), /Invalid template/);
  const down = fakeFetch(() => new Response("bad gateway", { status: 502 }));
  await assert.rejects(new Msg91Sender({ ...base, msg91AuthKey: "k", msg91TemplateId: "t" }, down.fn).sendOtp("9876543210", "1"), /HTTP 502/);
});

test("Twilio: basic auth, sender number or messaging service", async () => {
  const f = fakeFetch(() => new Response("{}", { status: 201 }));
  await new TwilioSender({ ...base, twilioAccountSid: "AC1", twilioAuthToken: "tok", twilioFrom: "+15550001111" }, f.fn).sendOtp("9876543210", "654321", 5);
  assert.equal(f.calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
  assert.equal((f.calls[0].init.headers as Record<string, string>).authorization, `Basic ${Buffer.from("AC1:tok").toString("base64")}`);
  const form = new URLSearchParams(String(f.calls[0].init.body));
  assert.equal(form.get("To"), "+919876543210");
  assert.equal(form.get("From"), "+15550001111");
  assert.match(form.get("Body")!, /^654321 is your ALIVE verification code\. It expires in 5 minutes/);

  await new TwilioSender({ ...base, twilioAccountSid: "AC1", twilioAuthToken: "tok", twilioFrom: "MG123" }, f.fn).sendOtp("9876543210", "1", 5);
  assert.equal(new URLSearchParams(String(f.calls[1].init.body)).get("MessagingServiceSid"), "MG123");
});

test("provider settings: none, complete, or a clear error", () => {
  assert.equal(smsSenderFromConfig(base), null);
  assert.equal(smsSenderFromConfig({ ...base, smsProvider: "msg91", msg91AuthKey: "k", msg91TemplateId: "t" })?.name, "msg91");
  assert.throws(() => smsSenderFromConfig({ ...base, smsProvider: "msg91", msg91AuthKey: "k" }), /needs MSG91_TEMPLATE_ID/);
  assert.throws(() => smsSenderFromConfig({ ...base, smsProvider: "twilio" }), /needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM/);
  assert.throws(() => smsSenderFromConfig({ ...base, smsProvider: "carrier-pigeon" }), /Unknown SMS_PROVIDER/);
});

const authOpts: AuthOptions = {
  otpDevCodes: false,
  autoApproveS: 0,
  sessionHours: 12,
  otpTtlS: 300,
  otpCooldownS: 30,
  otpPerHour: 5,
  otpMaxAttempts: 5,
  loginMaxAttempts: 5,
  loginLockS: 300,
};

test("OTP by SMS: the code goes only to the phone; a failed send leaves no usable code", async () => {
  const sent: { mobile: string; code: string; ttl: number }[] = [];
  let fail = false;
  const sms: SmsSender = {
    name: "fake",
    async sendOtp(mobile, code, ttl) {
      if (fail) throw new Error("provider down");
      sent.push({ mobile, code, ttl });
    },
  };
  const auth = new AuthService(openDb(":memory:"), authOpts, () => 1_000_000, () => {}, sms);

  const r = await auth.requestOtp("9876543210", "register");
  assert.equal(r.devCode, undefined);
  assert.deepEqual([sent[0].mobile, sent[0].ttl], ["9876543210", 5]);
  auth.verifyOtp(r.requestId, sent[0].code);

  fail = true;
  await assert.rejects(auth.requestOtp("9123456789", "register"), { code: "sms_failed" });
  // The failed attempt did not start the cooldown, so the driver can try again straight away.
  fail = false;
  await auth.requestOtp("9123456789", "register");
});

test("OTP with no SMS gateway and dev codes off is refused instead of silently lost", async () => {
  const auth = new AuthService(openDb(":memory:"), authOpts);
  await assert.rejects(auth.requestOtp("9876543210", "register"), { code: "sms_failed" });
});
