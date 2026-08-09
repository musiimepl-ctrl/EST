// Engineering Survey Tool — licensing API
// Handles: device activation, status refresh, and admin issue/renew/revoke/rebind.
// Storage: Netlify Blobs (a "licenses" store, one record per activation code).

import { getStore } from "@netlify/blobs";

const ADMIN_KEY = process.env.LICENSE_ADMIN_KEY; // set this in Netlify site env vars
const PLAN_DAYS = { weekly: 7, monthly: 30, quarterly: 90, yearly: 365 };

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json",
      // Same-origin in production (the app and API share a Netlify site), but
      // kept permissive here in case you test the API from another origin.
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type"
    }
  });
}

function genCode() {
  // 16 chars, grouped XXXX-XXXX-XXXX-XXXX, no ambiguous characters (0/O, 1/I).
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 16; i++) {
    s += chars[Math.floor(Math.random() * chars.length)];
    if ((i + 1) % 4 === 0 && i !== 15) s += "-";
  }
  return s;
}

function isAdmin(body) {
  return !!ADMIN_KEY && body.adminKey === ADMIN_KEY;
}

export default async (req) => {
  if (req.method === "OPTIONS") return json({});
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: "invalid_json" }, 400);
  }

  const store = getStore("licenses");

  try {
    switch (body.action) {

      // ---------------- Admin actions (require adminKey) ----------------

      case "admin_issue": {
        if (!isAdmin(body)) return json({ error: "unauthorized" }, 401);
        const plan = PLAN_DAYS[body.plan] ? body.plan : "monthly";
        const code = genCode();
        const rec = {
          code, plan, status: "unused", deviceId: null,
          customer: body.customer || "",
          createdAt: new Date().toISOString(),
          activatedAt: null, expiresAt: null
        };
        await store.setJSON(code, rec);
        return json({ code, rec });
      }

      case "admin_list": {
        if (!isAdmin(body)) return json({ error: "unauthorized" }, 401);
        const { blobs } = await store.list();
        const items = [];
        for (const b of blobs) {
          const rec = await store.get(b.key, { type: "json" });
          if (rec) items.push(rec);
        }
        items.sort((a, b2) => (b2.createdAt || "").localeCompare(a.createdAt || ""));
        return json({ items });
      }

      case "admin_renew": {
        if (!isAdmin(body)) return json({ error: "unauthorized" }, 401);
        const rec = await store.get(body.code, { type: "json" });
        if (!rec) return json({ error: "not_found" }, 404);
        const days = PLAN_DAYS[rec.plan] || 30;
        const base = rec.expiresAt && new Date(rec.expiresAt) > new Date() ? new Date(rec.expiresAt) : new Date();
        base.setDate(base.getDate() + days);
        rec.expiresAt = base.toISOString();
        rec.status = "active";
        await store.setJSON(body.code, rec);
        return json({ ok: true, rec });
      }

      case "admin_revoke": {
        if (!isAdmin(body)) return json({ error: "unauthorized" }, 401);
        const rec = await store.get(body.code, { type: "json" });
        if (!rec) return json({ error: "not_found" }, 404);
        rec.status = "revoked";
        await store.setJSON(body.code, rec);
        return json({ ok: true, rec });
      }

      case "admin_rebind": {
        // Transfer a license to a new device (customer sends their original
        // code + new Activation ID after losing/replacing their old device).
        if (!isAdmin(body)) return json({ error: "unauthorized" }, 401);
        const rec = await store.get(body.code, { type: "json" });
        if (!rec) return json({ error: "not_found" }, 404);
        rec.deviceId = body.newDeviceId;
        rec.status = "active";
        await store.setJSON(body.code, rec);
        return json({ ok: true, rec });
      }

      // ---------------- Device-facing actions ----------------

      case "activate": {
        const { code, deviceId } = body;
        if (!code || !deviceId) return json({ valid: false, reason: "missing_fields" }, 400);
        const rec = await store.get(code, { type: "json" });
        if (!rec) return json({ valid: false, reason: "not_found" });
        if (rec.status === "revoked") return json({ valid: false, reason: "revoked" });
        if (rec.deviceId && rec.deviceId !== deviceId) {
          return json({ valid: false, reason: "bound_to_other_device" });
        }
        // First activation on this device: bind it and start the plan period.
        if (!rec.deviceId) {
          rec.deviceId = deviceId;
          rec.status = "active";
          rec.activatedAt = new Date().toISOString();
          const days = PLAN_DAYS[rec.plan] || 30;
          const d = new Date();
          d.setDate(d.getDate() + days);
          rec.expiresAt = d.toISOString();
          await store.setJSON(code, rec);
        }
        const expired = rec.expiresAt && new Date(rec.expiresAt) < new Date();
        return json({
          valid: !expired,
          reason: expired ? "expired" : null,
          plan: rec.plan, expiresAt: rec.expiresAt, activatedAt: rec.activatedAt
        });
      }

      case "status": {
        const { code, deviceId } = body;
        if (!code || !deviceId) return json({ valid: false, reason: "missing_fields" }, 400);
        const rec = await store.get(code, { type: "json" });
        if (!rec) return json({ valid: false, reason: "not_found" });
        if (rec.status === "revoked") return json({ valid: false, reason: "revoked" });
        if (rec.deviceId && rec.deviceId !== deviceId) {
          return json({ valid: false, reason: "bound_to_other_device" });
        }
        const expired = rec.expiresAt && new Date(rec.expiresAt) < new Date();
        return json({
          valid: !expired,
          reason: expired ? "expired" : null,
          plan: rec.plan, expiresAt: rec.expiresAt, activatedAt: rec.activatedAt
        });
      }

      default:
        return json({ error: "unknown_action" }, 400);
    }
  } catch (e) {
    return json({ error: "server_error", message: String(e && e.message || e) }, 500);
  }
};

export const config = { path: "/api/license" };
