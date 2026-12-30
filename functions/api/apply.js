export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json();

    // Honeypot
    if (body.website_hp) {
      return Response.json({ ok: true }); // silently swallow spam
    }

    const { full_name, email, mobile, age_confirmed, tier } = body;
    if (!full_name || !email || !mobile || !age_confirmed || !tier) {
      return Response.json(
        { ok: false, error: "Please fill in all required fields." },
        { status: 400 }
      );
    }

    const BREVO_KEY = env.BREVO_API_KEY;
    if (!BREVO_KEY) {
      console.error("BREVO_API_KEY not set");
      return Response.json(
        { ok: false, error: "Service unavailable. Please email membership@dienstagcigars.com directly." },
        { status: 500 }
      );
    }

    const htmlContent = buildEmail(body);

    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": BREVO_KEY,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: { name: "Dienstag Cigar Lounge", email: "james@apexbranding.design" },
        to: [{ email: "membership@dienstagcigars.com", name: "Dienstag Membership" }],
        replyTo: { email: email, name: full_name },
        subject: `Membership Application — ${full_name} (${tier})`,
        htmlContent,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("Brevo error:", errText);
      return Response.json(
        { ok: false, error: "Could not send application. Please email membership@dienstagcigars.com directly." },
        { status: 500 }
      );
    }

    // Look up the Toast subscription plan URL for this tier
    const TOAST_URLS = {
      founders:    env.TOAST_PLAN_URL_FOUNDER,
      founder:     env.TOAST_PLAN_URL_FOUNDER,
      kaiser:      env.TOAST_PLAN_URL_KAISER,
      chancellor:  env.TOAST_PLAN_URL_CHANCELLOR,
      officer:     env.TOAST_PLAN_URL_OFFICER,
    };
    const tierKey = (tier || "").toLowerCase().replace(/\s+/g, "");
    const toast_url = TOAST_URLS[tierKey] || null;

    return Response.json({ ok: true, toast_url });
  } catch (e) {
    return Response.json(
      { ok: false, error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}

function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function row(label, value) {
  return `<tr>
    <td style="padding:7px 12px 7px 0;border-bottom:1px solid #e8e0d4;font-weight:600;color:#333;width:38%;vertical-align:top;">${label}</td>
    <td style="padding:7px 0;border-bottom:1px solid #e8e0d4;color:#555;">${esc(value) || "<em style='color:#aaa'>not provided</em>"}</td>
  </tr>`;
}

function buildEmail(data) {
  const {
    full_name, preferred_name, email, mobile, tier, preferred_term,
  } = data;
  return `
<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#222;background:#fdfaf7;border:1px solid #e0d8cc;padding:36px 40px;">
  <h2 style="margin:0 0 4px;font-size:1.6rem;color:#1a1a1a;">New Membership Application</h2>
  <p style="margin:0 0 28px;color:#888;font-size:0.85rem;font-family:Arial,sans-serif;">Received from the Dienstag Cigar Lounge website. Nonbinding — no payment collected.</p>

  <table style="width:100%;border-collapse:collapse;margin-bottom:28px;">
    ${row("Full name", full_name)}
    ${row("Preferred name", preferred_name)}
    ${row("Email", email)}
    ${row("Mobile", mobile)}
    ${row("Membership tier", tier)}
    ${row("Preferred term", preferred_term || "Not specified")}
    ${row("Age confirmed (21+)", "Yes")}
  </table>

  <p style="font-family:Arial,sans-serif;font-size:0.8rem;color:#aaa;border-top:1px solid #e8e0d4;padding-top:16px;margin:0;">
    Reply directly to this email to contact the applicant at ${esc(email)}.
  </p>
</div>`;
}
