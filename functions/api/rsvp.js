/**
 * POST /api/rsvp
 * Body: { event_id, name, email, guest_count, note }
 * Saves to D1 + sends notification to Daniel via Brevo.
 */

export async function onRequestPost({ request, env }) {
  try {
    const { event_id, name, email, guest_count, note } = await request.json();

    if (!event_id || !name || !email) {
      return Response.json({ ok: false, error: "Name and email are required." }, { status: 400 });
    }
    if (!email.includes("@")) {
      return Response.json({ ok: false, error: "Please enter a valid email address." }, { status: 400 });
    }

    const now = new Date().toISOString();
    const guests = parseInt(guest_count) || 0;

    // Save to D1
    if (env.CF_ACCOUNT_ID && env.CF_D1_LOCKERS_DB_ID) {
      await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            sql: "INSERT INTO rsvps (event_id, name, email, guest_count, note, created_at) VALUES (?,?,?,?,?,?)",
            params: [event_id, name.trim(), email.trim().toLowerCase(), guests, note || "", now],
          }),
        }
      );
    }

    // Notify Daniel via Brevo
    const eventLabel = event_id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    const totalGuests = guests + 1;

    if (env.BREVO_API_KEY) {
      await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: { name: "Dienstag Events", email: "james@apexbranding.design" },
          to: [{ email: "membership@dienstagcigars.com", name: "Dienstag Membership" }],
          replyTo: { email: email.trim(), name: name.trim() },
          subject: `New RSVP — ${eventLabel}: ${name}`,
          htmlContent: `
            <p>A new RSVP was submitted for <strong>${eventLabel}</strong>.</p>
            <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
              <tr><td style="padding:6px 16px 6px 0;color:#888;">Name</td><td style="padding:6px 0;">${name}</td></tr>
              <tr><td style="padding:6px 16px 6px 0;color:#888;">Email</td><td style="padding:6px 0;">${email}</td></tr>
              <tr><td style="padding:6px 16px 6px 0;color:#888;">Party size</td><td style="padding:6px 0;">${totalGuests}</td></tr>
              ${note ? `<tr><td style="padding:6px 16px 6px 0;color:#888;">Note</td><td style="padding:6px 0;">${note}</td></tr>` : ""}
            </table>
          `,
        }),
      });
    }

    // Confirmation email to guest
    if (env.BREVO_API_KEY) {
      await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: { name: "Dienstag Cigar Lounge", email: "james@apexbranding.design" },
          to: [{ email: email.trim(), name: name.trim() }],
          subject: `RSVP Confirmed — ${eventLabel}`,
          textContent: `Hi ${name.split(" ")[0]},\n\nYou're on the list for the Dienstag ${eventLabel} on January 20th, 2027. Doors open at 4:30 PM.\n\n680 Mead Drive, Suite 5\nNorth Liberty, Iowa\n\nWe'll see you there.\n\n— Dienstag Cigar Lounge\nmembership@dienstagcigars.com`,
        }),
      });
    }

    return Response.json({ ok: true });

  } catch (e) {
    console.error("RSVP error:", e);
    return Response.json({ ok: false, error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
