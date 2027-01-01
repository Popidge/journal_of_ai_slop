import { Resend } from "resend";
import {
  isPipelineSmokeTestMode,
  logPipelineSmokeTest,
} from "./pipelineSmokeTest";

const RESEND_FROM = process.env.RESEND_FROM ?? "editor@mail.journalofaislop.com";
export const RESEND_EMAIL_DELIVERY_FAILED =
  "RESEND_EMAIL_DELIVERY_FAILED" as const;

export interface ResendEmailParams {
  to: string;
  idempotencyKey: string;
  subject: string;
  html: string;
  text?: string;
}

export const sendResendEmail = async (params: ResendEmailParams) => {
  if (isPipelineSmokeTestMode()) {
    logPipelineSmokeTest("Resend delivery suppressed", {
      subject: params.subject,
    });
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("RESEND_API_KEY must be set to send email notifications");
  }

  try {
    const resend = new Resend(apiKey);
    const result = await resend.emails.send({
      from: RESEND_FROM,
      to: params.to,
      subject: params.subject,
      html: params.html,
      text: params.text,
    }, { idempotencyKey: params.idempotencyKey });
    if (result.error) {
      throw new Error("RESEND_PROVIDER_RESPONSE_ERROR");
    }
    return result;
  } catch {
    console.error("Resend email delivery failed", {
      operation: "send_email",
      subject: params.subject,
    });
    throw new Error(RESEND_EMAIL_DELIVERY_FAILED);
  }
};
