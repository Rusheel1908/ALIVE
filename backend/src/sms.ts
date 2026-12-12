/**
 * SMS gateway for OTPs. Pick one with SMS_PROVIDER:
 *
 *   msg91   MSG91 (India). In India, OTP SMS must use a DLT-registered template: create the OTP
 *           template in MSG91 (with the code as ##otp##, or the name in MSG91_OTP_VAR) and set
 *           MSG91_AUTH_KEY and MSG91_TEMPLATE_ID.
 *   twilio  Twilio. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (a sender number
 *           or a Messaging Service SID starting MG).
 *
 * With no provider, no SMS is sent (development: OTP_DEV_CODES returns the code instead).
 */
import type { config } from "./config.js";

export interface SmsSender {
  readonly name: string;
  /** Sends the code to a 10-digit Indian mobile number. Throws if the provider refuses it. */
  sendOtp(mobile: string, code: string, ttlMinutes: number): Promise<void>;
}

export type SmsOptions = Pick<
  typeof config,
  "smsProvider" | "smsTimeoutMs" | "msg91AuthKey" | "msg91TemplateId" | "msg91OtpVar" | "twilioAccountSid" | "twilioAuthToken" | "twilioFrom"
>;

type Fetch = typeof fetch;

export const otpText = (code: string, ttlMinutes: number) => `${code} is your ALIVE verification code. It expires in ${ttlMinutes} minutes. Do not share it with anyone.`;

async function failure(res: Response): Promise<Error> {
  const body = (await res.text().catch(() => "")).slice(0, 300);
  return new Error(`HTTP ${res.status}${body ? `: ${body}` : ""}`);
}

export class Msg91Sender implements SmsSender {
  readonly name = "msg91";
  constructor(
    private opts: Pick<SmsOptions, "msg91AuthKey" | "msg91TemplateId" | "msg91OtpVar" | "smsTimeoutMs">,
    private fetchFn: Fetch = fetch,
  ) {}

  async sendOtp(mobile: string, code: string): Promise<void> {
    const res = await this.fetchFn("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { authkey: this.opts.msg91AuthKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ template_id: this.opts.msg91TemplateId, short_url: "0", recipients: [{ mobiles: `91${mobile}`, [this.opts.msg91OtpVar]: code }] }),
      signal: AbortSignal.timeout(this.opts.smsTimeoutMs),
    });
    if (!res.ok) throw await failure(res);
    // MSG91 can answer 200 with { type: "error" }.
    const body = (await res.json().catch(() => null)) as { type?: string; message?: string } | null;
    if (body?.type === "error") throw new Error(body.message ?? "MSG91 refused the message");
  }
}

export class TwilioSender implements SmsSender {
  readonly name = "twilio";
  constructor(
    private opts: Pick<SmsOptions, "twilioAccountSid" | "twilioAuthToken" | "twilioFrom" | "smsTimeoutMs">,
    private fetchFn: Fetch = fetch,
  ) {}

  async sendOtp(mobile: string, code: string, ttlMinutes: number): Promise<void> {
    const { twilioAccountSid: sid, twilioAuthToken: token, twilioFrom: from } = this.opts;
    const form = new URLSearchParams({ To: `+91${mobile}`, Body: otpText(code, ttlMinutes) });
    form.set(from.startsWith("MG") ? "MessagingServiceSid" : "From", from);
    const res = await this.fetchFn(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(this.opts.smsTimeoutMs),
    });
    if (!res.ok) throw await failure(res);
  }
}

/** The sender chosen in the settings, or null for none. Throws if a provider is chosen but not fully set up. */
export function smsSenderFromConfig(opts: SmsOptions, fetchFn: Fetch = fetch): SmsSender | null {
  const need = (names: [string, string][]) => {
    const missing = names.filter(([, v]) => !v).map(([n]) => n);
    if (missing.length) throw new Error(`SMS_PROVIDER=${opts.smsProvider} needs ${missing.join(", ")}`);
  };
  switch (opts.smsProvider) {
    case "":
    case "none":
      return null;
    case "msg91":
      need([
        ["MSG91_AUTH_KEY", opts.msg91AuthKey],
        ["MSG91_TEMPLATE_ID", opts.msg91TemplateId],
      ]);
      return new Msg91Sender(opts, fetchFn);
    case "twilio":
      need([
        ["TWILIO_ACCOUNT_SID", opts.twilioAccountSid],
        ["TWILIO_AUTH_TOKEN", opts.twilioAuthToken],
        ["TWILIO_FROM", opts.twilioFrom],
      ]);
      return new TwilioSender(opts, fetchFn);
    default:
      throw new Error(`Unknown SMS_PROVIDER "${opts.smsProvider}" (use msg91 or twilio)`);
  }
}
