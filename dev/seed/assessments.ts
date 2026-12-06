import { NOW, dedupeEmails, isoZ, person, pgTime, rng, type Row } from "./gen";

const r = rng(20261028);
const H = 3600_000;
const D = 24 * H;

/* organizations ----------------------------------------------------------- */
const ORGS = [
  ["Najd Polytechnic", "najd-poly", "SA", "enterprise"],
  ["Riyadh Code Academy", "rca", "SA", "enterprise"],
  ["Halcyon Systems", "halcyon", "AE", "team"],
  ["Qamar Health", "qamar-health", "SA", "team"],
  ["Example Labs", "example", "SA", "enterprise"],
  ["Sahm Fintech", "sahm", "BH", "free"],
] as const;

const organizations: Row[] = ORGS.map(([name, slug, country, plan], i) => ({
  id: r.uuid(),
  name,
  slug,
  country,
  plan,
  settings: {
    branding: { primary: r.pick(["#0F6E56", "#1D4ED8", "#B45309", "#0E7490"]), logo_url: `https://cdn.assess.test/orgs/${slug}/logo.svg` },
    sso: plan === "enterprise" ? { provider: r.pick(["keycloak", "azure_ad", "okta"]), enforced: r.chance(0.6), domains: [`${slug}.edu.test`] } : null,
    proctoring: { default_policy: r.pick(["strict", "standard", "relaxed"]), retention_days: r.pick([30, 90, 180]) },
    seats: plan === "free" ? 25 : r.pick([250, 500, 1200, 4000]),
  },
  created_at: pgTime(NOW - (400 - i * 37) * D, r),
}));

/* reviewers --------------------------------------------------------------- */
const reviewers: Row[] = Array.from({ length: 9 }, (_, i) => {
  const p = person(r, "assess.test");
  return {
    id: r.uuid(),
    full_name: p.name,
    email: p.email,
    role: i < 2 ? "lead" : i < 7 ? "proctor" : "auditor",
    active: i !== 5,
    created_at: pgTime(NOW - r.int(60, 300) * D, r),
  };
});
dedupeEmails(reviewers);

/* candidates -------------------------------------------------------------- */
const UNIS = ["King Saud University", "KFUPM", "Imam Abdulrahman Bin Faisal University", "Princess Nourah University", "University of Jeddah", "Alfaisal University", "Taibah University"];
const DEGREES = ["BSc Computer Science", "BSc Software Engineering", "BSc Information Systems", "MSc Data Science", "BEng Computer Engineering", "Diploma, Network Engineering"];
const TAGS = ["cohort-2026b", "scholarship", "bootcamp", "returning", "priority", "referral", "accessibility", "remote"];

const candidates: Row[] = Array.from({ length: 84 }, (_, i) => {
  const p = person(r);
  const created = NOW - r.int(3, 220) * D - r.int(0, 23) * H;
  const handle = p.email.split("@")[0].replace(/\./g, "-");
  return {
    id: r.uuid(),
    organization_id: (organizations[i % 5] as Row).id,
    full_name: p.name,
    email: p.email,
    locale: r.weighted([["ar-SA", 6], ["en-US", 3], ["en-GB", 1]]),
    tags: TAGS.filter(() => r.chance(0.18)),
    profile: {
      headline: r.pick(["Backend engineer", "CS undergraduate", "Data analyst moving into engineering", "Full-stack developer", "Site reliability intern", null]),
      education: Array.from({ length: r.int(1, 2) }, (_, k) => ({
        institution: r.pick(UNIS),
        degree: r.pick(DEGREES),
        graduated: 2019 + r.int(0, 7) - k * 3,
        gpa: r.chance(0.7) ? r.round(3 + r.next() * 2, 2) : null,
      })),
      links: {
        github: r.chance(0.75) ? `https://github.com/${handle}` : null,
        linkedin: r.chance(0.6) ? `https://www.linkedin.com/in/${handle}` : null,
      },
      preferences: { language: r.pick(["ar", "en"]), notifications: { email: true, sms: r.chance(0.4), push: r.chance(0.5) } },
      accessibility: r.chance(0.12) ? { extra_time_pct: r.pick([25, 50]), screen_reader: r.chance(0.3) } : null,
    },
    created_at: pgTime(created, r),
    last_seen_at: r.chance(0.85) ? pgTime(NOW - r.int(1, 2000) * 60_000 * 6, r) : null,
  };
});
dedupeEmails(candidates);

/* exams ------------------------------------------------------------------- */
const EXAMS = [
  ["Backend Engineering, Level 2", "BE-201", 120],
  ["Distributed Systems Fundamentals", "DS-110", 90],
  ["SQL and Data Modeling", "DB-140", 75],
  ["Secure Coding Practices", "SEC-210", 60],
  ["Frontend Architecture", "FE-220", 90],
  ["Cloud Operations", "OPS-130", 90],
  ["Algorithms I", "ALG-101", 120],
  ["Python Proficiency", "PY-100", 60],
  ["Incident Response Simulation", "SEC-305", 150],
  ["Data Engineering Pipelines", "DE-230", 105],
  ["Applied Cryptography", "SEC-320", 120],
] as const;
const SECTIONS = ["Algorithms", "Data structures", "Concurrency", "HTTP and APIs", "Storage engines", "Indexing", "Threat modeling", "Observability", "Networking", "Testing"];

const exams: Row[] = EXAMS.map(([title, code, minutes], i) => {
  const status = i === 10 ? "draft" : i === 8 ? "archived" : "published";
  return {
    id: r.uuid(),
    organization_id: (organizations[i % 4] as Row).id,
    title,
    code,
    duration_minutes: minutes,
    passing_score: r.pick([60, 65, 70, 75]),
    status,
    config: {
      sections: Array.from({ length: r.int(2, 4) }, (_, k) => ({
        id: `s${k + 1}`,
        title: r.pick(SECTIONS),
        questions: r.int(6, 18),
        weight: 0,
        shuffle: r.chance(0.7),
      })).map((s, _k, all) => ({ ...s, weight: Math.round((1 / all.length) * 100) / 100 })),
      proctoring: { webcam: r.chance(0.8), fullscreen: true, paste: r.pick(["block", "warn", "allow"]), max_focus_loss: r.pick([3, 5, 8]) },
      grading: { mode: r.pick(["auto", "auto", "hybrid"]), rubric_version: "2026.2" },
    },
    published_at: status === "draft" ? null : pgTime(NOW - r.int(20, 160) * D, r),
    created_at: pgTime(NOW - r.int(170, 260) * D, r),
  };
});

/* attempts: the integrity document is the flagship JSONB ------------------ */
type Ev = { seq: number; type: string; at: string; metadata: Record<string, unknown> | null };

function integrityFor(start: number, durationMs: number, intensity: number, rich = false) {
  const events: Ev[] = [];
  let t = start;
  let seq = 0;
  const push = (type: string, metadata: Ev["metadata"], gap = r.int(20, 600) * 1000) => {
    t += gap;
    events.push({ seq: ++seq, type, at: isoZ(t + r.int(0, 999)), metadata });
  };
  push("session.start", { client_version: "4.18.2", camera: "FaceTime HD Camera", permissions: ["camera", "fullscreen"] }, 0);
  push("fullscreen.enter", null, 1800);
  const count = rich ? 24 : Math.min(28, Math.round(4 + intensity * 18 * r.next()));
  let pastes = 0;
  let unfocused = 0;
  let faces = 0;
  for (let i = 0; i < count && t < start + durationMs - 120_000; i++) {
    const kind = rich
      ? ["answer.saved", "focus.lost", "focus.regained", "answer.saved", "clipboard.paste", "answer.saved", "face.missing", "face.restored", "answer.saved", "answer.saved", "face.multiple", "answer.saved", "network.offline", "focus.lost", "focus.regained", "fullscreen.exit", "fullscreen.enter", "answer.saved", "tab.switch", "focus.regained", "answer.saved", "clipboard.paste", "answer.saved", "answer.saved"][i]
      : r.weighted<string>([["answer.saved", 10], ["focus.lost", 3 * intensity], ["clipboard.paste", 1.4 * intensity], ["face.missing", intensity], ["face.multiple", 0.7 * intensity], ["network.offline", 0.8], ["fullscreen.exit", intensity]]);
    const q = `q_${String(r.int(1, 24)).padStart(2, "0")}`;
    switch (kind) {
      case "answer.saved":
        push(kind, { question_id: q, revision: r.int(1, 4), autosave: r.chance(0.6), bytes: r.int(80, 2400) });
        break;
      case "focus.lost": {
        const ms = r.int(1200, 24000);
        unfocused += ms;
        push(kind, { visibility: r.pick(["hidden", "blurred"]), duration_ms: ms, foreground_app: rich ? "Notes" : r.pick([null, "Slack", "Notes", "Terminal", "Safari"]) });
        if (!rich) push("focus.regained", { after_ms: ms }, ms);
        break;
      }
      case "focus.regained":
        push(kind, { after_ms: r.int(2000, 14000) }, r.int(2, 14) * 1000);
        break;
      case "clipboard.paste":
        pastes++;
        push(kind, {
          question_id: q,
          chars: r.int(40, 640),
          source: r.weighted([["external", 3], ["internal", 1]]),
          preview: r.pick(["def merge_intervals(xs):\n    xs.sort(key=lambda x: x[0])", "SELECT o.id, COUNT(*) FILTER (WHERE", "for (let i = 0; i < n; i++) {", "SELECT DISTINCT ON (candidate_id)"]),
          blocked: false,
        });
        break;
      case "face.missing":
        faces++;
        push(kind, { duration_ms: r.int(900, 9000), frame: { id: `frm_${r.hex(10)}`, url: `s3://proctor-frames/${r.hex(6)}/${r.hex(12)}.jpg`, captured_at: isoZ(t) }, confidence: r.round(0.6 + r.next() * 0.39, 2) });
        break;
      case "face.restored":
        push(kind, { after_ms: r.int(1000, 7000) }, r.int(2, 8) * 1000);
        break;
      case "face.multiple":
        faces++;
        push(kind, {
          faces: r.int(2, 3),
          confidence: r.round(0.82 + r.next() * 0.17, 3),
          frame: { id: `frm_${r.hex(10)}`, url: `s3://proctor-frames/${r.hex(6)}/${r.hex(12)}.jpg`, captured_at: isoZ(t), bounding_boxes: [[412, 188, 164, 164], [902, 244, 120, 128]] },
          model: { name: "faceguard", version: "2.3.1" },
          reviewed: false,
        });
        break;
      case "network.offline":
        push(kind, { effective_type: r.pick(["4g", "3g", "wifi"]), rtt_ms: r.int(40, 900) });
        push("network.online", { offline_ms: r.int(2000, 40000), queued_events: r.int(0, 6) }, r.int(3, 30) * 1000);
        break;
      case "network.online":
        push(kind, { offline_ms: r.int(2000, 40000), queued_events: r.int(0, 6) }, r.int(3, 30) * 1000);
        break;
      case "fullscreen.exit":
        push(kind, { reason: r.pick(["escape_key", "os_gesture", "window_resize"]) });
        if (!rich) push("fullscreen.enter", null, r.int(2, 20) * 1000);
        break;
      case "fullscreen.enter":
        push(kind, null, r.int(2, 20) * 1000);
        break;
      case "tab.switch":
        push(kind, { to: "about:blank", duration_ms: r.int(3000, 30000) });
        break;
    }
  }
  t = Math.max(t, start + durationMs - 30_000);
  push("session.submit", { answered: r.int(18, 24), of: 24, auto: r.chance(0.1) }, 0);
  // Frames are captured a beat before the event that reports them.
  for (const e of events) {
    const frame = e.metadata?.frame as { captured_at?: string } | undefined;
    if (frame) frame.captured_at = isoZ(Date.parse(e.at) - r.int(120, 900));
  }

  const flags = events
    .filter((e) => ["clipboard.paste", "face.multiple", "tab.switch", "fullscreen.exit"].includes(e.type) && (e.type !== "clipboard.paste" || e.metadata?.source === "external"))
    .map((e) => ({
      code: { "clipboard.paste": "PASTE_EXTERNAL", "face.multiple": "MULTIPLE_FACES", "tab.switch": "TAB_SWITCH", "fullscreen.exit": "FULLSCREEN_EXIT" }[e.type],
      severity: e.type === "face.multiple" || e.type === "clipboard.paste" ? "high" : "medium",
      event_seq: e.seq,
      auto: true,
    }));
  const score = Math.min(0.99, r.round(0.04 + flags.length * 0.17 + unfocused / 250000 + r.next() * 0.1, 2));
  return {
    version: 3,
    risk: { score, level: score > 0.7 ? "high" : score > 0.4 ? "elevated" : "low", model: "heuristic-v4.2", computed_at: isoZ(t + 4000) },
    environment: { fullscreen_required: true, lockdown_browser: false, screens: rich ? 2 : r.weighted([[1, 8], [2, 2]]), webcam: { enabled: true, resolution: "1280x720", frames_captured: Math.round(durationMs / 15000) } },
    events,
    flags,
    summary: { events: events.length, focus_lost: events.filter((e) => e.type === "focus.lost").length, unfocused_ms: unfocused, pastes, face_anomalies: faces },
    review: flags.length > 1 ? { status: "pending", assigned_to: null, queue: "integrity-high", sla_due_at: isoZ(t + 48 * H) } : null,
  };
}

const BROWSERS = [
  ["Chrome", "130.0.6723.92", "macOS 15.1"],
  ["Chrome", "129.0.6668.101", "Windows 11"],
  ["Safari", "18.1", "macOS 15.1"],
  ["Edge", "130.0.2849.56", "Windows 11"],
  ["Firefox", "132.0", "Ubuntu 24.04"],
] as const;

const attempts: Row[] = [];
for (let i = 0; i < 132; i++) {
  const exam = i === 0 ? exams[0] : r.pick(exams.filter((e) => e.status !== "draft"));
  const cand = i === 0 ? candidates[0] : r.pick(candidates);
  const start = NOW - (i === 0 ? 3 * H + 17 * 60_000 : r.int(5, 60 * 24) * 3600_000 * 0.9);
  const inProgress = i > 0 && i % 23 === 4;
  const durMs = ((exam.duration_minutes as number) * 60_000) * (0.55 + r.next() * 0.42);
  const integrity = integrityFor(start, durMs, i === 0 ? 1 : r.weighted([[0.1, 5], [0.45, 3], [0.9, 2]]), i === 0);
  const flagged = integrity.flags.length >= 2;
  const status = inProgress ? "in_progress" : i % 31 === 7 ? "voided" : flagged ? "flagged" : r.chance(0.8) ? "graded" : "submitted";
  const [bname, bver, os] = r.pick(BROWSERS);
  attempts.push({
    id: r.uuid(),
    exam_id: exam.id,
    candidate_id: cand.id,
    status,
    score: status === "graded" || status === "flagged" ? r.round(38 + r.next() * 60, 1) : null,
    started_at: pgTime(start, r),
    submitted_at: inProgress ? null : pgTime(start + durMs, r),
    duration_s: inProgress ? null : Math.round(durMs / 1000),
    integrity,
    client: {
      browser: { name: bname, version: bver },
      os,
      screen: { width: r.pick([1512, 1440, 1920, 2560]), height: r.pick([982, 900, 1080, 1440]), dpr: r.pick([1, 2, 2]) },
      ip: `10.${r.int(16, 31)}.${r.int(0, 255)}.${r.int(2, 254)}`,
      timezone: "Asia/Riyadh",
      languages: r.chance(0.6) ? ["ar-SA", "en-US"] : ["en-US"],
    },
    reviewed_by: flagged && r.chance(0.5) ? (r.pick(reviewers) as Row).id : null,
    created_at: pgTime(start - 4000, r),
    updated_at: pgTime(start + durMs + r.int(5, 4000) * 1000, r),
  });
}
attempts.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));

/* proctor sessions -------------------------------------------------------- */
const proctor_sessions: Row[] = attempts
  .filter((a) => a.status === "flagged" || a.status === "voided" || r.chance(0.15))
  .map((a) => {
    const start = Date.parse(String(a.started_at));
    const verdict = a.status === "voided" ? "violation" : a.reviewed_by ? r.pick(["clear", "suspicious", "violation"]) : null;
    return {
      id: r.uuid(),
      attempt_id: a.id,
      reviewer_id: a.reviewed_by ?? (r.chance(0.4) ? (r.pick(reviewers) as Row).id : null),
      verdict,
      recording_url: `s3://proctor-recordings/${String(a.id).slice(0, 8)}/session.webm`,
      notes: verdict === "violation" ? "Second face visible at 00:41:12 and 01:02:40. Pasted solution matches public gist." : verdict === "clear" ? "Focus losses consistent with notification banners. No action." : null,
      started_at: pgTime(start + 3 * H, r),
      ended_at: verdict ? pgTime(start + 3 * H + r.int(6, 40) * 60_000, r) : null,
    };
  });

/* audit.events: before/after snapshots, the natural JSON comparison -------- */
const auditEvents: Row[] = [];
for (const a of attempts.slice(0, 60)) {
  const integ = a.integrity as ReturnType<typeof integrityFor>;
  const actor = (r.pick(reviewers) as Row).id;
  const base = { status: "submitted", score: a.score, reviewed_by: null, integrity: { risk: integ.risk, flags: integ.flags.slice(0, Math.max(0, integ.flags.length - 1)), review: integ.review, summary: integ.summary } };
  if (a.status === "flagged" || a.status === "voided" || a === attempts[0]) {
    const after = {
      ...base,
      status: a.status === "in_progress" ? "flagged" : a.status,
      reviewed_by: a.reviewed_by ?? actor,
      integrity: {
        ...base.integrity,
        risk: { ...integ.risk, score: Math.min(0.99, r.round(integ.risk.score + 0.11, 2)), level: "high", model: "heuristic-v4.3", computed_at: isoZ(Date.parse(String(a.updated_at)) + 60_000) },
        flags: [...integ.flags.map((f) => (f.code === "FULLSCREEN_EXIT" ? { ...f, severity: "high" } : f)), { code: "MANUAL_REVIEW", severity: "high", event_seq: null, auto: false, note: "Escalated by reviewer" }],
        review: { status: "escalated", assigned_to: actor, queue: "integrity-high", sla_due_at: integ.review?.sla_due_at ?? null, escalated_at: isoZ(Date.parse(String(a.updated_at)) + 120_000) },
      },
    };
    auditEvents.push({ id: 0, actor_id: actor, entity: "public.attempts", entity_id: a.id, action: "update", before: base, after, occurred_at: pgTime(Date.parse(String(a.updated_at)) + 120_000, r) });
  }
  auditEvents.push({ id: 0, actor_id: null, entity: "public.attempts", entity_id: a.id, action: "insert", before: null, after: { status: "in_progress", score: null, reviewed_by: null }, occurred_at: a.created_at });
}
// Sequence ids follow time, as a bigserial would.
auditEvents.sort((x, y) => String(x.occurred_at).localeCompare(String(y.occurred_at)));
auditEvents.forEach((e, i) => (e.id = 4_918_402 + i * 3 + (i % 3)));
auditEvents.reverse();

/* billing ------------------------------------------------------------------ */
const invoices: Row[] = Array.from({ length: 48 }, (_, i) => {
  const org = organizations[i % organizations.length] as Row;
  const issued = NOW - (i * 7 + r.int(0, 5)) * D;
  const lines = Array.from({ length: r.int(1, 4) }, () => {
    const item = r.pick([["Proctored attempts", 1450], ["Seat licence", 5900], ["Live proctor hours", 21000], ["Custom exam authoring", 180000]] as const);
    const qty = r.int(1, item[1] > 20000 ? 3 : 400);
    return { sku: item[0].toLowerCase().replace(/ /g, "_"), description: item[0], quantity: qty, unit_cents: item[1], tax_rate: 0.15 };
  });
  const net = lines.reduce((s, l) => s + l.quantity * l.unit_cents, 0);
  const status = i < 3 ? "open" : i === 7 ? "void" : r.chance(0.1) ? "open" : "paid";
  return {
    id: r.uuid(),
    organization_id: org.id,
    number: `INV-2026-${String(1480 - i).padStart(5, "0")}`,
    status,
    currency: "SAR",
    total_cents: Math.round(net * 1.15),
    line_items: lines,
    issued_at: pgTime(issued, r),
    due_at: pgTime(issued + 30 * D),
  };
});

const payments: Row[] = [];
const webhooks: Row[] = [];
let hookId = 5120044;
for (const inv of invoices) {
  if (inv.status === "void") continue;
  const tries = inv.status === "open" ? r.int(0, 1) : r.weighted([[1, 7], [2, 2], [3, 1]]);
  for (let k = 0; k < tries; k++) {
    const last = k === tries - 1;
    const status = inv.status === "paid" && last ? "succeeded" : "failed";
    const method = r.weighted([["mada", 4], ["card", 3], ["apple_pay", 2], ["bank_transfer", 1]]);
    const at = Date.parse(String(inv.issued_at)) + r.int(1, 20) * D + k * 3 * H;
    const id = r.uuid();
    const gw = `pay_${r.hex(24)}`;
    const response = {
      id: gw,
      status: status === "succeeded" ? "captured" : "failed",
      amount: inv.total_cents,
      currency: "SAR",
      source:
        method === "bank_transfer"
          ? { type: "bank_transfer", iban_last4: r.hex(4).toUpperCase(), bank: r.pick(["SNB", "Al Rajhi", "Riyad Bank"]) }
          : { type: method === "apple_pay" ? "applepay" : "creditcard", company: method === "mada" ? "mada" : r.pick(["visa", "mastercard"]), last4: String(r.int(1000, 9999)), name: "TEST CARDHOLDER", exp: { month: r.int(1, 12), year: 2028 } },
      three_ds: method === "bank_transfer" ? null : { version: "2.2.0", enrolled: true, eci: status === "succeeded" ? "05" : "07", authentication: status === "succeeded" ? "Y" : r.pick(["N", "U"]) },
      fees: { gateway_cents: Math.round(Number(inv.total_cents) * 0.022), vat_cents: Math.round(Number(inv.total_cents) * 0.0033) },
      failure: status === "failed" ? { code: r.pick(["insufficient_funds", "do_not_honor", "3ds_failed", "expired_card"]), message: "Transaction declined by issuer", retryable: r.chance(0.6) } : null,
      metadata: { invoice: inv.number, organization: inv.organization_id },
      created_at: isoZ(at),
    };
    payments.push({ id, invoice_id: inv.id, amount_cents: inv.total_cents, method, status, gateway_ref: gw, gateway_response: response, created_at: pgTime(at, r) });
    for (let w = 0; w < r.weighted([[1, 6], [2, 2], [3, 1]]); w++) {
      const ok = w > 0 || r.chance(0.75);
      webhooks.push({
        id: hookId++,
        payment_id: id,
        event: status === "succeeded" ? "payment.captured" : "payment.failed",
        attempt: w + 1,
        response_status: ok ? 200 : r.pick([500, 502, 504, null]),
        payload: { type: status === "succeeded" ? "payment.captured" : "payment.failed", api_version: "2025-11-01", data: { object: response }, delivery: { id: `dlv_${r.hex(16)}`, attempt: w + 1, signature: `t=${Math.floor(at / 1000)},v1=${r.hex(32)}` } },
        delivered_at: ok ? pgTime(at + (w + 1) * 61_000, r) : null,
        created_at: pgTime(at + w * 60_000, r),
      });
    }
  }
}
payments.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
webhooks.sort((a, b) => Number(b.id) - Number(a.id));

export const assessments = { organizations, reviewers, candidates, exams, attempts, proctor_sessions, invoices, payments, webhooks, auditEvents };
