// Supabase Edge Function: validate-license
// Deploy করুন: Supabase Dashboard → Edge Functions → validate-license → এই code paste করুন
//
// অথবা CLI দিয়ে:
//   supabase functions deploy validate-license

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
      return json({ valid: false, error: "Key required" }, 400);
    }
    if (!device_id || typeof device_id !== "string") {
      return json({ valid: false, error: "Device ID required" }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // Key lookup
    const { data: license, error: dbErr } = await supabase
      .from("license_keys")
      .select("*")
      .eq("key", key.trim().toUpperCase())
      .maybeSingle();

    if (dbErr) return json({ valid: false, error: "DB error" }, 500);
    if (!license) return json({ valid: false, error: "Invalid key" }, 200);

    // Status check
    if (license.status === "revoked") {
      return json({ valid: false, error: "Key has been revoked" }, 200);
    }
    if (license.status === "expired") {
      return json({ valid: false, error: "Key has expired" }, 200);
    }

    // Expiry check
    if (license.expires_at) {
      const exp = new Date(license.expires_at);
      if (exp < new Date()) {
        // Mark as expired in DB
        await supabase
          .from("license_keys")
          .update({ status: "expired" })
          .eq("key", license.key);
        return json({ valid: false, error: "Key has expired" }, 200);
      }
    }

    // ── DEVICE BINDING (auto-rebind) ───────────────────────────────────────────
    // এক সময়ে এক device — কিন্তু নতুন device এলে পুরনো binding নিজে থেকে সরে গিয়ে
    // নতুন device-এ bind হয়। ফলে admin ছাড়াই device বদলানো যায়।
    const lockedDevice = license.activated_device_id || license.device_id;

    if (lockedDevice === device_id) {
      // Same device → just refresh last_validated_at
      await supabase
        .from("license_keys")
        .update({ last_validated_at: new Date().toISOString() })
        .eq("key", license.key);
    } else {
      // New / different device → rebind this key to the current device
      await supabase
        .from("license_keys")
        .update({
          device_id: device_id,
          activated_device_id: device_id,
          activated_at: license.activated_at || new Date().toISOString(),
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
    }, 200);

  } catch (err) {
    return json({ valid: false, error: "Server error: " + String(err) }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
