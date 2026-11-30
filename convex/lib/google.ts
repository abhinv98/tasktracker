/** Google's OAuth token endpoint, for both the first exchange and every refresh. */
export async function googleToken(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      ...params,
    }),
  });
  return (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    /** The permissions Google actually granted, space separated. On its consent
     *  screen each one is a separate tick, so this can be less than was asked for. */
    scope?: string;
    error?: string;
  };
}

/** What the connect asks for: reading and writing events (interview booking makes them). */
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
/** Whether a connection's granted scopes let us make events. Rows saved before the scope was kept have none: read only. */
export const canWriteCalendar = (scope: string | undefined) => (scope ?? "").split(" ").includes(CALENDAR_SCOPE);

type Answer<T> = { status: "ok"; data: T } | { status: "reconnect" } | { status: "failed" };

/**
 * One call to the Calendar API on a person's primary calendar, using their
 * stored (already unsealed) refresh token. Three outcomes, because callers
 * must tell them apart: Google's answer; `reconnect` when Google no longer
 * accepts the token or it does not cover this (access withdrawn there, a box
 * left unticked); `failed` for anything passing.
 */
export async function calendarCall<T>(refreshToken: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<Answer<T>> {
  const token = await googleToken({ refresh_token: refreshToken, grant_type: "refresh_token" }).catch(() => null);
  if (!token) return { status: "failed" };
  if (!token.access_token) return { status: token.error === "invalid_grant" ? "reconnect" : "failed" };
  const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token.access_token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  }).catch(() => null);
  if (res?.status === 401 || res?.status === 403) return { status: "reconnect" };
  if (!res?.ok) return { status: "failed" };
  // A delete answers with nothing at all.
  return { status: "ok", data: (res.status === 204 ? {} : await res.json()) as T };
}

/** Events on a person's primary calendar between two moments (see calendarCall for the outcomes). */
export async function calendarEvents<E>(
  refreshToken: string,
  range: { timeMin: number; timeMax: number },
  extra: Record<string, string> = {}
): Promise<{ status: "ok"; items: E[] } | { status: "reconnect" } | { status: "failed" }> {
  const params = new URLSearchParams({
    timeMin: new Date(range.timeMin).toISOString(),
    timeMax: new Date(range.timeMax).toISOString(),
    singleEvents: "true",
    ...extra,
  });
  const got = await calendarCall<{ items?: E[] }>(refreshToken, `events?${params}`);
  return got.status === "ok" ? { status: "ok", items: got.data.items ?? [] } : got;
}
