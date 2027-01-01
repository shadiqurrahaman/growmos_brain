/**
 * Turns library and server errors into plain sentences. Nothing a server or library said is ever repeated:
 * those texts can echo passwords or tokens.
 */
import { UserError } from "../../../knowledge";
import { SendError } from "./types";

/** The mailbox refused the sign-in or a permission: waiting will not help, it has to be connected again. */
export class LoginError extends UserError {}

export const MAY_HAVE_LEFT = "The connection dropped while sending. The email may or may not have left.";
export const MESSAGE_GONE = "That email is no longer in the mailbox.";

/** Failures that happen before a connection exists, so nothing can have been sent. */
const NOT_CONNECTED =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_INTERNET_DISCONNECTED|ERR_PROXY_CONNECTION_FAILED|ERR_CERT_/;
const TLS_PROBLEM = /ETLS|ERR_TLS|ERR_SSL|CERT|SELF_SIGNED|UNABLE_TO_VERIFY|wrong version number/i;

type LooseError = {
  code?: string;
  originalCode?: string;
  message?: string;
  cause?: { code?: string };
  responseCode?: number;
  authenticationFailed?: boolean;
  tlsFailed?: boolean;
};

function describe(error: unknown): string {
  const e = (error ?? {}) as LooseError;
  return [e.code, e.originalCode, e.cause?.code, e.message].filter(Boolean).join(" ");
}

export function neverConnected(error: unknown): boolean {
  return NOT_CONNECTED.test(describe(error));
}

/** For IMAP and SMTP failures (testing and reading). */
export function mailServerError(error: unknown): UserError {
  if (error instanceof UserError) return error;
  const e = (error ?? {}) as LooseError;
  if (e.authenticationFailed || e.code === "EAUTH") {
    return new LoginError("The mail server didn't accept the username or password. Many providers need an app password.");
  }
  if (e.tlsFailed || TLS_PROBLEM.test(describe(error))) {
    return new UserError("Couldn't make a secure connection to the mail server. Check the server name, port and security.");
  }
  return new UserError("Couldn't reach the mail server. Check your internet connection and the server settings.");
}

/** `handedOver`: the text of the email had started going to the server. */
export function smtpSendError(error: unknown, handedOver: boolean): SendError {
  const e = (error ?? {}) as LooseError;
  const code = e.responseCode && e.responseCode >= 400 ? e.responseCode : null;
  if (handedOver && !code) return new SendError(MAY_HAVE_LEFT, "unknown");
  if (e.code === "EENVELOPE") {
    return new SendError(`The mail server refused the address${code ? ` (code ${code})` : ""}.`, "not_sent");
  }
  if (e.code === "EAUTH" || !code) {
    const why = mailServerError(error);
    return new SendError(why.message, "not_sent", why instanceof LoginError);
  }
  return new SendError(`The mail server refused the email (code ${code}).`, "not_sent");
}

/** A failed call to Google or Microsoft. No status means no answer arrived. */
export class ApiError extends Error {
  constructor(
    readonly status: number | null,
    readonly notConnected = false,
  ) {
    super(status ? `HTTP ${status}` : "No answer");
    this.name = "ApiError";
  }
}

export function apiUserError(service: string, error: unknown): UserError {
  if (error instanceof UserError) return error;
  if (!(error instanceof ApiError)) return new UserError(`Something went wrong while talking to ${service}. Try again.`);
  const status = error.status;
  if (status === null) return new UserError(`Couldn't reach ${service}. Check your internet connection.`);
  if (status === 401) return new LoginError(`${service} sign-in expired. Reconnect this account.`);
  if (status === 403) {
    return new LoginError(`${service} didn't allow this. Reconnect this account and allow every permission.`);
  }
  if (status === 404) return new UserError(MESSAGE_GONE);
  if (status === 429) return new UserError(`${service} is asking us to slow down. Try again later.`);
  if (status >= 500) return new UserError(`${service} is having problems right now. Try again later.`);
  return new UserError(`${service} rejected the request (code ${status}).`);
}

/** A failure of the one request that actually sends. */
export function apiSendError(service: string, error: unknown): SendError {
  if (error instanceof SendError) return error;
  if (error instanceof UserError) return new SendError(error.message, "not_sent", error instanceof LoginError);
  if (error instanceof ApiError) {
    const { status, notConnected } = error;
    const refused = status !== null ? status < 500 && status !== 408 : notConnected;
    if (refused) {
      const why = apiUserError(service, error);
      return new SendError(why.message, "not_sent", why instanceof LoginError);
    }
  }
  return new SendError(MAY_HAVE_LEFT, "unknown");
}
