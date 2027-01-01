/** The real calendars, from a signed-in account. */
import { Api, type FetchLike } from "../mail/api";
import type { GoogleSignIn } from "../mail/oauthGoogle";
import type { MicrosoftSignIn } from "../mail/oauthMicrosoft";
import { GoogleCalendar } from "./google";
import { MicrosoftCalendar } from "./microsoft";
import type { CalendarFactory } from "./types";

export function realCalendarFactory(deps: { fetch: FetchLike; google: GoogleSignIn; microsoft: MicrosoftSignIn }): CalendarFactory {
  return (account) => {
    const service = account.auth === "google" ? deps.google : deps.microsoft;
    const api = new Api({ fetch: deps.fetch, tokens: service.tokenSource(account.tokens, account.saveTokens) });
    return account.auth === "google" ? new GoogleCalendar(api) : new MicrosoftCalendar(api);
  };
}
