import crypto from "node:crypto";

const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const META_SCOPES = [
  "instagram_basic",
  "pages_read_engagement",
  "pages_show_list",
];
const META_VERSION_RE = /^v\d+\.\d+$/;

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function appendQuery(url, params) {
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

export function createIntegrations({
  store,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  if (!store) throw new Error("An Ultron store is required for account integrations.");
  const pendingStates = new Map();

  function getMetaVersion() {
    const version = env.META_GRAPH_VERSION || "v23.0";
    if (!META_VERSION_RE.test(version)) {
      throw httpError("META_GRAPH_VERSION must use the format v23.0.", 500);
    }
    return version;
  }

  function getKey() {
    const value = env.ULTRON_TOKEN_ENCRYPTION_KEY || "";
    if (!/^[\da-f]{64}$/i.test(value)) {
      throw httpError(
        "Set ULTRON_TOKEN_ENCRYPTION_KEY to a random 64-character hexadecimal key before connecting accounts.",
        503
      );
    }
    return Buffer.from(value, "hex");
  }

  function encryptCredential(credential) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(credential), "utf8"),
      cipher.final(),
    ]);
    return {
      version: 1,
      iv: iv.toString("hex"),
      tag: cipher.getAuthTag().toString("hex"),
      data: ciphertext.toString("hex"),
    };
  }

  function decryptCredential(encrypted) {
    if (!encrypted || encrypted.version !== 1) {
      throw httpError("Stored account credentials are invalid. Disconnect and reconnect the account.", 500);
    }
    try {
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        getKey(),
        Buffer.from(encrypted.iv, "hex")
      );
      decipher.setAuthTag(Buffer.from(encrypted.tag, "hex"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encrypted.data, "hex")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext);
    } catch (error) {
      if (error.statusCode) throw error;
      throw httpError(
        "Could not decrypt saved account credentials. Check ULTRON_TOKEN_ENCRYPTION_KEY or reconnect.",
        500
      );
    }
  }

  function providerConfig(provider) {
    if (provider === "google") {
      return {
        clientId: env.GOOGLE_CLIENT_ID || "",
        clientSecret: env.GOOGLE_CLIENT_SECRET || "",
      };
    }
    if (provider === "instagram") {
      return {
        clientId: env.META_APP_ID || "",
        clientSecret: env.META_APP_SECRET || "",
      };
    }
    throw httpError("Unsupported account provider.", 404);
  }

  function callbackUrl(provider) {
    const base = (env.ULTRON_PUBLIC_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, "");
    return `${base}/api/integrations/${provider}/callback`;
  }

  function ensureReady(provider) {
    if (env.VERCEL) {
      throw httpError("Account OAuth requires a persistent Node server; connect accounts from the local ULTRON server.", 503);
    }
    const config = providerConfig(provider);
    getKey();
    if (!config.clientId || !config.clientSecret) {
      const names = provider === "google"
        ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET"
        : "META_APP_ID and META_APP_SECRET";
      throw httpError(`Add ${names} to .env and restart ULTRON before connecting this account.`, 503);
    }
    return config;
  }

  function getStatus() {
    const status = {};
    for (const provider of ["google", "instagram"]) {
      const credential = store.getIntegrationCredential(provider);
      const config = providerConfig(provider);
      const missing = [];
      if (!config.clientId || !config.clientSecret) {
        missing.push(provider === "google"
          ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET"
          : "META_APP_ID and META_APP_SECRET");
      }
      if (!/^[\da-f]{64}$/i.test(env.ULTRON_TOKEN_ENCRYPTION_KEY || "")) {
        missing.push("ULTRON_TOKEN_ENCRYPTION_KEY");
      }
      let profile = null;
      let connected = Boolean(credential);
      let error = "";
      if (credential) {
        try {
          profile = decryptCredential(credential).profile || null;
        } catch (err) {
          connected = false;
          error = err.message;
        }
      }
      status[provider] = {
        configured: missing.length === 0 && !env.VERCEL,
        connected,
        account: provider === "google" ? profile?.email || "" : profile?.username || "",
        setupMessage: env.VERCEL
          ? "Account OAuth requires a persistent local Node server."
          : missing.length
            ? `Add ${missing.join(", ")} to .env, then restart ULTRON.`
            : "",
        error,
      };
    }
    return status;
  }

  function makeAuthorizationUrl(provider, state) {
    const config = ensureReady(provider);
    const redirectUri = callbackUrl(provider);
    if (provider === "google") {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      appendQuery(url, {
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GOOGLE_SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
      });
      return url.toString();
    }
    const url = new URL(`https://www.facebook.com/${getMetaVersion()}/dialog/oauth`);
    appendQuery(url, {
      client_id: config.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: META_SCOPES.join(","),
      state,
    });
    return url.toString();
  }

  function startOAuth(provider) {
    ensureReady(provider);
    const state = crypto.randomBytes(32).toString("hex");
    pendingStates.set(state, { provider, expiresAt: now() + 10 * 60 * 1000 });
    return { authorizationUrl: makeAuthorizationUrl(provider, state) };
  }

  function consumeState(provider, state) {
    const pending = pendingStates.get(state);
    pendingStates.delete(state);
    if (!pending || pending.provider !== provider || pending.expiresAt < now()) {
      throw httpError("Account authorization expired. Start the connection again.", 400);
    }
  }

  async function fetchJson(url, options = {}) {
    let response;
    try {
      response = await fetchImpl(url, {
        ...options,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw httpError(`Account provider request failed: ${error.message}`, 502);
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok || payload.error) {
      const providerMessage = payload.error?.message || payload.error_description;
      throw httpError(providerMessage || `Account provider request failed (${response.status}).`, 502);
    }
    return payload;
  }

  async function exchangeGoogleCode(code, config) {
    const body = new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: callbackUrl("google"),
      grant_type: "authorization_code",
    });
    const tokens = await fetchJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!tokens.access_token) throw httpError("Google did not return an access token.", 502);
    const profile = await fetchJson("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const existing = store.getIntegrationCredential("google");
    const previous = existing ? decryptCredential(existing) : {};
    const refreshToken = tokens.refresh_token || previous.refreshToken || "";
    if (!refreshToken) {
      throw httpError(
        "Google did not issue offline access. Revoke ULTRON in your Google account permissions and connect again.",
        502
      );
    }
    const credential = {
      accessToken: tokens.access_token,
      refreshToken,
      expiresAt: now() + Number(tokens.expires_in || 3600) * 1000,
      profile: { email: profile.email || "", name: profile.name || "" },
    };
    store.setIntegrationCredential("google", encryptCredential(credential));
    return credential.profile;
  }

  async function exchangeInstagramCode(code, config) {
    const version = getMetaVersion();
    const shortTokenUrl = appendQuery(
      new URL(`https://graph.facebook.com/${version}/oauth/access_token`),
      {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: callbackUrl("instagram"),
        code,
      }
    );
    const shortToken = await fetchJson(shortTokenUrl);
    if (!shortToken.access_token) throw httpError("Meta did not return an access token.", 502);

    const longTokenUrl = appendQuery(
      new URL(`https://graph.facebook.com/${version}/oauth/access_token`),
      {
        grant_type: "fb_exchange_token",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        fb_exchange_token: shortToken.access_token,
      }
    );
    const token = await fetchJson(longTokenUrl);
    if (!token.access_token) throw httpError("Meta did not return a long-lived access token.", 502);

    const accountsUrl = appendQuery(
      new URL(`https://graph.facebook.com/${version}/me/accounts`),
      {
        fields: "id,name,access_token,instagram_business_account{id}",
        limit: 100,
        access_token: token.access_token,
      }
    );
    const pages = await fetchJson(accountsUrl);
    const page = (pages.data || []).find((item) => item.instagram_business_account?.id);
    if (!page) {
      throw httpError(
        "No Instagram professional account was found. Link an Instagram Creator or Business account to a Facebook Page, then reconnect.",
        422
      );
    }
    const instagramId = page.instagram_business_account.id;
    const profileUrl = appendQuery(
      new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(instagramId)}`),
      {
        fields: "id,username,account_type,media_count,followers_count",
        access_token: page.access_token || token.access_token,
      }
    );
    const profile = await fetchJson(profileUrl);
    const credential = {
      accessToken: page.access_token || token.access_token,
      expiresAt: now() + Number(token.expires_in || 60 * 24 * 60 * 60) * 1000,
      accountId: instagramId,
      profile: {
        username: profile.username || "",
        accountType: profile.account_type || "",
        mediaCount: profile.media_count ?? null,
      },
    };
    store.setIntegrationCredential("instagram", encryptCredential(credential));
    return credential.profile;
  }

  async function completeOAuth(provider, { state, code } = {}) {
    const config = ensureReady(provider);
    consumeState(provider, state);
    if (typeof code !== "string" || !code) {
      throw httpError("The account provider did not return an authorization code.", 400);
    }
    if (provider === "google") return exchangeGoogleCode(code, config);
    return exchangeInstagramCode(code, config);
  }

  function cancelOAuth(provider, state) {
    consumeState(provider, state);
  }

  function readCredential(provider) {
    const encrypted = store.getIntegrationCredential(provider);
    if (!encrypted) {
      throw httpError(`Connect ${provider === "google" ? "Google" : "Instagram"} in Settings first.`, 409);
    }
    return decryptCredential(encrypted);
  }

  async function googleAccessToken() {
    const credential = readCredential("google");
    if (credential.expiresAt > now() + 60_000) return credential.accessToken;
    if (!credential.refreshToken) {
      throw httpError("Google authorization expired. Reconnect Google in Settings.", 401);
    }
    const config = ensureReady("google");
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: credential.refreshToken,
      grant_type: "refresh_token",
    });
    const tokens = await fetchJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!tokens.access_token) {
      throw httpError("Google could not refresh its account authorization. Reconnect Google in Settings.", 401);
    }
    credential.accessToken = tokens.access_token;
    credential.expiresAt = now() + Number(tokens.expires_in || 3600) * 1000;
    store.setIntegrationCredential("google", encryptCredential(credential));
    return credential.accessToken;
  }

  async function googleGet(url) {
    const token = await googleAccessToken();
    return fetchJson(url, { headers: { Authorization: `Bearer ${token}` } });
  }

  async function analyzeGmail(query) {
    const listUrl = appendQuery(
      new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages"),
      { q: query || "newer_than:14d", maxResults: 5 }
    );
    const messages = await googleGet(listUrl);
    const results = await Promise.all((messages.messages || []).slice(0, 5).map(async (message) => {
      const detailUrl = appendQuery(
        new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(message.id)}`),
        { format: "metadata" }
      );
      for (const headerName of ["From", "Subject", "Date"]) {
        detailUrl.searchParams.append("metadataHeaders", headerName);
      }
      const detail = await googleGet(detailUrl);
      const headers = detail.payload?.headers || [];
      const header = (name) => headers.find((item) => item.name?.toLowerCase() === name.toLowerCase())?.value || "";
      return {
        from: header("From").slice(0, 180),
        subject: header("Subject").slice(0, 180),
        date: header("Date").slice(0, 80),
        snippet: (detail.snippet || "").slice(0, 360),
      };
    }));
    return { source: "Gmail", query: query || "newer_than:14d", messages: results };
  }

  async function analyzeCalendar(query, days) {
    const start = new Date(now());
    const end = new Date(now() + days * 24 * 60 * 60 * 1000);
    const url = appendQuery(new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events"), {
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      maxResults: 10,
      singleEvents: true,
      orderBy: "startTime",
      q: query,
    });
    const response = await googleGet(url);
    return {
      source: "Google Calendar",
      windowDays: days,
      events: (response.items || []).map((event) => ({
        title: (event.summary || "(untitled event)").slice(0, 180),
        start: event.start?.dateTime || event.start?.date || "",
        end: event.end?.dateTime || event.end?.date || "",
        location: (event.location || "").slice(0, 180),
        details: (event.description || "").slice(0, 300),
      })),
    };
  }

  async function analyzeYouTube() {
    const channelsUrl = appendQuery(
      new URL("https://www.googleapis.com/youtube/v3/channels"),
      { part: "snippet,statistics,contentDetails", mine: "true" }
    );
    const channels = await googleGet(channelsUrl);
    const channel = channels.items?.[0];
    if (!channel) throw httpError("No YouTube channel was found for this Google account.", 404);
    const uploadsId = channel.contentDetails?.relatedPlaylists?.uploads;
    let videos = [];
    if (uploadsId) {
      const playlistUrl = appendQuery(
        new URL("https://www.googleapis.com/youtube/v3/playlistItems"),
        { part: "snippet,contentDetails", playlistId: uploadsId, maxResults: 5 }
      );
      const playlist = await googleGet(playlistUrl);
      videos = (playlist.items || []).map((item) => ({
        title: (item.snippet?.title || "").slice(0, 180),
        publishedAt: item.snippet?.publishedAt || "",
        videoId: item.contentDetails?.videoId || "",
      }));
    }
    return {
      source: "YouTube",
      channel: {
        title: channel.snippet?.title || "",
        description: (channel.snippet?.description || "").slice(0, 300),
        subscribers: channel.statistics?.subscriberCount || "hidden",
        views: channel.statistics?.viewCount || "0",
        videos: channel.statistics?.videoCount || "0",
      },
      recentVideos: videos,
    };
  }

  async function analyzeInstagram() {
    const credential = readCredential("instagram");
    if (credential.expiresAt <= now()) {
      throw httpError("Instagram authorization expired. Reconnect Instagram in Settings.", 401);
    }
    const version = getMetaVersion();
    const url = appendQuery(
      new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(credential.accountId)}/media`),
      {
        fields: "id,caption,media_type,timestamp,like_count,comments_count,permalink",
        limit: 5,
        access_token: credential.accessToken,
      }
    );
    const response = await fetchJson(url);
    return {
      source: "Instagram",
      account: credential.profile,
      recentMedia: (response.data || []).map((media) => ({
        caption: (media.caption || "").slice(0, 360),
        type: media.media_type || "",
        publishedAt: media.timestamp || "",
        likes: media.like_count ?? null,
        comments: media.comments_count ?? null,
        permalink: media.permalink || "",
      })),
    };
  }

  async function analyze({ source, query = "", days = 7 } = {}) {
    const cleanQuery = typeof query === "string" ? query.trim().slice(0, 200) : "";
    const dayCount = Number.isInteger(days) ? Math.min(30, Math.max(1, days)) : 7;
    if (source === "gmail") return analyzeGmail(cleanQuery);
    if (source === "calendar") return analyzeCalendar(cleanQuery, dayCount);
    if (source === "youtube") return analyzeYouTube();
    if (source === "instagram") return analyzeInstagram();
    throw httpError("Choose gmail, calendar, youtube, or instagram as the analysis source.", 400);
  }

  function disconnect(provider) {
    providerConfig(provider);
    store.deleteIntegrationCredential(provider);
    return getStatus();
  }

  return { getStatus, startOAuth, completeOAuth, cancelOAuth, analyze, disconnect };
}
