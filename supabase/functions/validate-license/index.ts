// Supabase Edge Function: validate-license
// Deploy: Supabase Dashboard → Edge Functions → validate-license → paste this code → Deploy
// অথবা CLI: supabase functions deploy validate-license --project-ref gpdxvzdgloxgbyhudvxd

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FN_VERSION = "v4-strict-lock-2026-07-01";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }

  try {
    const { key, device_id } = await req.json();

    if (!key || typeof key !== "string") {
      return json({ valid: false, error: "Key required", _v: FN_VERSION }, 400);
    }
    if (!device_id || typeof device_id !== "string") {
      return json({ valid: false, error: "Device ID required", _v: FN_VERSION }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const cleanKey = key.trim().toUpperCase();

    // Key lookup — case-insensitive, trimmed
    const { data: license, error: dbErr } = await supabase
      .from("license_keys")
      .select("*")
      .ilike("key", cleanKey)
      .maybeSingle();

    if (dbErr) {
      return json({ valid: false, error: "DB error: " + dbErr.message, _v: FN_VERSION }, 500);
    }
    if (!license) {
      return json({ valid: false, message: "License not found or inactive", error: "Invalid key", _v: FN_VERSION, _lookup: cleanKey }, 200);
    }

    // Status check
    if (license.status === "revoked") {
      return json({ valid: false, error: "Key has been revoked", _v: FN_VERSION }, 200);
    }
    if (license.status === "expired") {
      return json({ valid: false, error: "Key has expired", _v: FN_VERSION }, 200);
    }
    if (license.status && license.status !== "active") {
      return json({ valid: false, error: "Key inactive (" + license.status + ")", _v: FN_VERSION }, 200);
    }

    // Expiry check
    if (license.expires_at) {
      const exp = new Date(license.expires_at);
      if (exp < new Date()) {
        await supabase.from("license_keys").update({ status: "expired" }).eq("key", license.key);
        return json({ valid: false, error: "Key has expired", _v: FN_VERSION }, 200);
      }
    }

    // ── DEVICE BINDING (auto-rebind) ───────────────────────────────────────────
    // কড়া one-device lock: প্রথম যে device activate করে, key শুধু সেই device-এই চলবে।
    // অন্য device এলে BLOCK — admin DB থেকে device খালি না করা পর্যন্ত rebind হবে না।
    const lockedDevice = license.activated_device_id || license.device_id;

    if (lockedDevice) {
      // Key ইতিমধ্যে একটা device-এ locked
      if (lockedDevice !== device_id) {
        // অন্য device → BLOCK
        return json({
          valid: false,
          error: "This key is already activated on another device. Contact admin to unlock.",
          _v: FN_VERSION,
        }, 200);
      }
      // একই device → শুধু last_validated_at refresh
      await supabase
        .from("license_keys")
        .update({ last_validated_at: new Date().toISOString() })
        .eq("key", license.key);
    } else {
      // প্রথম activation → এই device-এ lock করে দাও
      await supabase
        .from("license_keys")
        .update({
          device_id: device_id,
          activated_device_id: device_id,
          activated_at: new Date().toISOString(),
          last_validated_at: new Date().toISOString(),
        })
        .eq("key", license.key);
    }

    // Success
    return json({
      valid: true,
      ok: true,
      status: "active",
      key: license.key,
      user_name: license.user_name || "User",
      expires_at: license.expires_at || "lifetime",
      license_id: license.id,
      _v: FN_VERSION,
    }, 200);

  } catch (err) {
    return json({ valid: false, error: "Server error: " + String(err), _v: FN_VERSION }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
