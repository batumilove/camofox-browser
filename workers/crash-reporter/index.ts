/**
 * Cloudflare Worker relay for camofox-browser crash reports.
 *
 * Accepts anonymized crash/hang/stall reports from clients and files them as
 * GitHub Issues using a GitHub App. The private key lives here as an env secret
 * -- never shipped in the npm package.
 *
 * Routes:
 *   POST /report  -- file or deduplicate a crash report
 *   GET  /source  -- returns { commit, sha256 } for verification
 *   GET  /health  -- health check
 *
 * Env secrets (set via `wrangler secret put`):
 *   REPORT_TOKEN, GH_APP_ID, GH_INSTALL_ID, GH_PRIVATE_KEY
 *
 * Source: https://github.com/batumilove/camofox-browser/blob/master/workers/crash-reporter/index.ts
 */

interface Env {
  GH_APP_ID: string;
  GH_INSTALL_ID: string;
  GH_PRIVATE_KEY: string;
  GH_REPO: string;
  REPORT_TOKEN: string;
  REPORTS: DurableObjectNamespace;
}

const HOUR_MS = 3_600_000;
const MAX_REPORT_BYTES = 96 * 1024;

async function readReport(request: Request): Promise<CrashReport | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REPORT_BYTES) {
        await reader.cancel();
        throw new RangeError("report too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return validatePayload(JSON.parse(text + decoder.decode()));
  } finally {
    reader.releaseLock();
  }
}

// --- GitHub App JWT ---
async function signJwt(appId: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const payload = btoa(JSON.stringify({ iss: appId, iat: now - 60, exp: now + 600 }))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const unsigned = `${header}.${payload}`;

  // GH_PRIVATE_KEY is raw base64-encoded PKCS#8 DER (no PEM headers).
  // To generate: openssl pkcs8 -topk8 -inform PEM -outform DER -nocrypt -in key.pem | base64
  const binaryKey = Uint8Array.from(atob(privateKeyPem.replace(/\s/g, "")), (c) => c.charCodeAt(0));

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8", binaryKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, new TextEncoder().encode(unsigned));
  const b64sig = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  return `${unsigned}.${b64sig}`;
}

async function getInstallationToken(env: Env): Promise<string | null> {
  const jwt = await signJwt(env.GH_APP_ID, env.GH_PRIVATE_KEY);
  const resp = await fetch(
    `https://api.github.com/app/installations/${env.GH_INSTALL_ID}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "camofox-telemetry",
      },
    },
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as { token: string };
  return data.token;
}

// --- Payload validation ---
const VALID_TYPES = new Set([
  "crash", "hang", "stuck", "stuck:event-loop", "stuck:tab-lock",
  "leak:native-memory", "signal:SIGTERM", "signal:SIGSEGV", "signal:SIGABRT",
]);

function isValidType(type: string): boolean {
  if (VALID_TYPES.has(type)) return true;
  // Allow hang:*, signal:*, stuck:*, leak:*
  return /^(hang|signal|stuck|leak|crash):[\w\-.:]+$/.test(type);
}

interface CrashReport {
  type: string;
  signature: string;
  version: string;
}

const MIN_VERSION = "1.10.0";

function isVersionAllowed(version?: string): boolean {
  if (!version || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) return false;
  const parts = version.split(".").map(Number);
  const min = MIN_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((parts[i] || 0) > (min[i] || 0)) return true;
    if ((parts[i] || 0) < (min[i] || 0)) return false;
  }
  return true; // equal
}

function validatePayload(data: unknown): CrashReport | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.type !== "string" || !isValidType(d.type)) return null;
  if (typeof d.signature !== "string" || !/^[0-9a-f]{8}$/.test(d.signature)) return null;
  if (d.type.length > 64 || typeof d.version !== "string" || !isVersionAllowed(d.version)) return null;
  return { type: d.type, signature: d.signature, version: d.version };
}

// --- Issue creation ---
async function findExistingIssue(token: string, repo: string, signature: string): Promise<number | null> {
  const q = encodeURIComponent(`repo:${repo} is:issue is:open "[${signature}]" in:title`);
  const resp = await fetch(`https://api.github.com/search/issues?q=${q}&per_page=1`, {
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "camofox-telemetry",
    },
  });
  if (!resp.ok) throw new Error("Issue search failed");
  const data = (await resp.json()) as { items?: { number: number }[] };
  return data.items?.[0]?.number ?? null;
}

async function commentOnIssue(token: string, repo: string, issueNumber: number, body: string): Promise<boolean> {
  const resp = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`, {
    method: "POST",
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "camofox-telemetry",
    },
    body: JSON.stringify({ body: body.slice(0, 4096) }),
  });
  return resp.ok;
}

async function createIssue(
  token: string, repo: string, title: string, body: string, labels: string[],
): Promise<string | null> {
  const resp = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "camofox-telemetry",
    },
    body: JSON.stringify({ title, body, labels }),
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as { html_url?: string };
  return data.html_url ?? null;
}

// --- Source verification ---
// These are replaced at deploy time by the CI workflow
const COMMIT_SHA = "__COMMIT_SHA__";
const SOURCE_SHA256 = "__SOURCE_SHA256__";

// --- Request handler ---
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    // GET /health
    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({ status: "ok" }, { headers: cors });
    }

    // GET /source
    if (url.pathname === "/source" && request.method === "GET") {
      return Response.json({
        commit: COMMIT_SHA,
        sha256: SOURCE_SHA256,
        source: "https://github.com/batumilove/camofox-browser/blob/master/workers/crash-reporter/index.ts",
      }, { headers: cors });
    }

    // POST /report
    if (url.pathname === "/report" && request.method === "POST") {
      if (!env.REPORT_TOKEN || !env.REPORTS || !env.GH_REPO || !/^[\w.-]+\/[\w.-]+$/.test(env.GH_REPO)) {
        return Response.json({ error: "relay unconfigured" }, { status: 503 });
      }
      if (request.headers.get("Authorization") !== "Bearer " + env.REPORT_TOKEN) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      try {
        const report = await readReport(request);
        if (!report) return Response.json({ error: "invalid report" }, { status: 400 });
        const store = env.REPORTS.get(env.REPORTS.idFromName(env.GH_REPO));
        return await store.fetch("https://relay.internal/report", { method: "POST", body: JSON.stringify(report) });
      } catch (error) {
        if (error instanceof RangeError) return Response.json({ error: "report too large" }, { status: 413 });
        if (error instanceof SyntaxError) return Response.json({ error: "invalid json" }, { status: 400 });
        return Response.json({ error: "relay unavailable" }, { status: 503 });
      }
    }

    return Response.json({ error: "not found" }, { status: 404, headers: cors });
  },
};

// One object per destination repository shares the delivery budget across isolates.
// Storage contains only attempt times and successfully delivered signatures.
export class ReportLedger {
  private state: DurableObjectState;
  private env: Env;
  private pending = new Set<string>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const report = validatePayload(await request.json());
    if (!report) return Response.json({ error: "invalid report" }, { status: 400 });
    const { signature } = report;
    if (this.pending.has(signature)) return Response.json({ error: "delivery pending" }, { status: 503 });
    this.pending.add(signature);
    try {
      const now = Date.now();
      const decision = await this.state.storage.transaction(async tx => {
        const last = await tx.get<number>("sent:" + signature);
        if (last && now - last < HOUR_MS) return "deduped";
        const attempts = (await tx.get<number[]>("attempts") || []).filter(at => now - at < HOUR_MS);
        if (attempts.length >= 30) return "limited";
        await tx.put("attempts", [...attempts, now]);
        return "deliver";
      });
      if (decision === "deduped") return Response.json({ status: decision });
      if (decision === "limited") return Response.json({ error: "rate limited" }, { status: 429 });

      const response = await this.deliver(report);
      await this.state.storage.transaction(async tx => {
        await tx.put("sent:" + signature, Date.now());
        if (await tx.getAlarm() === null) await tx.setAlarm(Date.now() + HOUR_MS);
      });
      return response;
    } catch {
      return Response.json({ error: "delivery unavailable" }, { status: 502 });
    } finally {
      this.pending.delete(signature);
    }
  }

  async deliver(report: CrashReport): Promise<Response> {
    const { signature, type, version } = report;
    const token = await getInstallationToken(this.env);
    if (!token) throw new Error();
    const repo = this.env.GH_REPO;
    const issue = await findExistingIssue(token, repo, signature);
    const body = `- **Version:** ${version}\n- **Type:** ${type}\n- **Signature:** ${signature}`;
    const delivered = issue
      ? await commentOnIssue(token, repo, issue, body)
      : await createIssue(token, repo, `[${signature}] ${type}`, body, ["auto-report"]);
    if (!delivered) throw new Error();
    return Response.json(issue ? { status: "commented", issue } : { status: "created", url: delivered });
  }

  async alarm(): Promise<void> {
    await this.state.storage.transaction(async tx => {
      const now = Date.now();
      const entries = await tx.list<number>({ prefix: "sent:" });
      let next = Infinity;
      for (const [key, at] of entries) {
        if (at + HOUR_MS <= now) await tx.delete(key);
        else next = Math.min(next, at + HOUR_MS);
      }
      if (Number.isFinite(next)) await tx.setAlarm(next);
    });
  }
}
