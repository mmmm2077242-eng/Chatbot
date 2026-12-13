// بوت واحد لواتساب + ماسنجر + إنستجرام
// بدون أي مكتبات خارجية — محتاج Node 18 أو أحدث فقط.

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");

// ---------- تحميل ملف .env (اختياري) ----------
try {
  for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#") && !(m[1] in process.env)) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
} catch {}

const env = process.env;
const CFG = {
  port: env.PORT || 3000,
  verifyToken: env.VERIFY_TOKEN,
  appSecret: env.APP_SECRET,
  graph: `https://graph.facebook.com/${env.GRAPH_VERSION || "v21.0"}`,
  waToken: env.WHATSAPP_TOKEN,
  waPhoneId: env.WHATSAPP_PHONE_NUMBER_ID,
  pageToken: env.PAGE_ACCESS_TOKEN, // ماسنجر + إنستجرام
  claudeKey: env.ANTHROPIC_API_KEY,
  model: env.CLAUDE_MODEL || "claude-haiku-5-5",
  dryRun: env.DRY_RUN === "true", // يطبع الردود بدل ما يبعتها (للتجربة)
  instructions:
    env.BOT_INSTRUCTIONS ||
    "أنت مساعد خدمة عملاء ودود وبتتكلم باختصار. رد بنفس لغة ولهجة العميل. " +
      "لو معرفتش إجابة سؤال، قول للعميل إن فريق الدعم هيتواصل معاه. ما تألفش معلومات.",
};

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- ذاكرة المحادثات (في الرام) ----------
const convos = new Map(); // "platform:userId" -> { msgs: [], t: timestamp }
const MAX_TURNS = 12;

function remember(key, role, content) {
  const c = convos.get(key) || { msgs: [], t: 0 };
  c.msgs.push({ role, content });
  if (c.msgs.length > MAX_TURNS) c.msgs.splice(0, c.msgs.length - MAX_TURNS);
  while (c.msgs.length && c.msgs[0].role !== "user") c.msgs.shift();
  c.t = Date.now();
  convos.set(key, c);
  return c.msgs;
}

setInterval(() => {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  for (const [k, v] of convos) if (v.t < cutoff) convos.delete(k);
}, 3600 * 1000).unref();

// منع معالجة نفس الرسالة مرتين (ميتا ساعات بتعيد الإرسال)
const seen = new Set();
function isDuplicate(id) {
  if (!id) return false;
  if (seen.has(id)) return true;
  seen.add(id);
  if (seen.size > 5000) seen.delete(seen.values().next().value);
  return false;
}

// ---------- توليد الرد ----------
// ردود جاهزة: بتشتغل لو مفيش مفتاح Claude، أو لو Claude وقع. عدّلها على نشاطك.
const RULES = [
  { re: /(مرحبا|اهلا|أهلا|سلام|السلام|هاي|هلا|صباح|مساء|hello|\bhi\b)/i, reply: "أهلاً بيك! 👋 أقدر أساعدك إزاي؟" },
  { re: /(سعر|اسعار|أسعار|بكام|كام|price)/i, reply: "للأسعار تواصل مع فريق المبيعات وهيبعتولك التفاصيل. 💬" },
  { re: /(عنوان|فين|مكان|فرع|location)/i, reply: "اكتبلنا منطقتك وهنقولك أقرب فرع ليك. 📍" },
  { re: /(مواعيد|ساعات|بتفتحوا|hours)/i, reply: "مواعيد العمل من 9 الصبح لـ 9 المسا، كل يوم ما عدا الجمعة." },
  { re: /(شكرا|شكراً|thanks|thx)/i, reply: "العفو! لو محتاج أي حاجة تانية أنا موجود. 🙏" },
];
const FALLBACK = "وصلتني رسالتك! فريق الدعم هيرد عليك في أقرب وقت. 🙏";

function ruleReply(text) {
  for (const r of RULES) if (r.re.test(text)) return r.reply;
  return FALLBACK;
}

async function claudeReply(history) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": CFG.claudeKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: CFG.model,
      max_tokens: 500,
      system: CFG.instructions,
      messages: history,
    }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}

async function makeReply(key, text) {
  const history = remember(key, "user", text);
  let reply;
  if (CFG.claudeKey) {
    try {
      reply = await claudeReply(history);
    } catch (e) {
      log("Claude failed, using rules:", e.message);
    }
  }
  reply = reply || ruleReply(text);
  remember(key, "assistant", reply);
  return reply;
}

// ---------- الإرسال عن طريق Graph API ----------
async function graphPost(url, token, payload) {
  if (CFG.dryRun) return log("[DRY_RUN] →", url, JSON.stringify(payload));
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Graph ${res.status}: ${await res.text()}`);
}

const senders = {
  whatsapp: (to, text) =>
    graphPost(`${CFG.graph}/${CFG.waPhoneId}/messages`, CFG.waToken, {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    }),
  messenger: (to, text) =>
    graphPost(`${CFG.graph}/me/messages`, CFG.pageToken, {
      recipient: { id: to },
      messaging_type: "RESPONSE",
      message: { text },
    }),
  instagram: (to, text) =>
    graphPost(`${CFG.graph}/me/messages`, CFG.pageToken, {
      recipient: { id: to },
      message: { text },
    }),
};

const LIMITS = { whatsapp: 4000, messenger: 1900, instagram: 950 };

function chunk(text, size) {
  const parts = [];
  while (text.length > size) {
    let cut = text.lastIndexOf("\n", size);
    if (cut < size / 2) cut = text.lastIndexOf(" ", size);
    if (cut < size / 2) cut = size;
    parts.push(text.slice(0, cut).trim());
    text = text.slice(cut).trim();
  }
  if (text) parts.push(text);
  return parts;
}

async function send(platform, to, text) {
  for (const part of chunk(text, LIMITS[platform])) await senders[platform](to, part);
}

// ---------- استخراج الرسايل من الـ Webhook ----------
function extractMessages(body) {
  const out = [];
  if (body.object === "whatsapp_business_account") {
    for (const e of body.entry || [])
      for (const c of e.changes || [])
        for (const m of c.value?.messages || [])
          out.push({
            platform: "whatsapp",
            userId: m.from,
            id: m.id,
            text: m.type === "text" ? m.text?.body : null,
          });
  } else if (body.object === "page" || body.object === "instagram") {
    const platform = body.object === "page" ? "messenger" : "instagram";
    for (const e of body.entry || [])
      for (const ev of e.messaging || []) {
        const msg = ev.message;
        if (!msg || msg.is_echo) continue; // تجاهل رسايل البوت نفسه
        out.push({ platform, userId: ev.sender?.id, id: msg.mid, text: msg.text || null });
      }
  }
  return out;
}

async function handleMessage({ platform, userId, id, text }) {
  if (!userId || isDuplicate(id)) return;
  log(`← ${platform} ${userId}: ${text ?? "[غير نصي]"}`);
  try {
    if (platform === "whatsapp" && !CFG.dryRun) {
      // علامة "تمت القراءة" (مش مهمة، لو فشلت عادي)
      graphPost(`${CFG.graph}/${CFG.waPhoneId}/messages`, CFG.waToken, {
        messaging_product: "whatsapp",
        status: "read",
        message_id: id,
      }).catch(() => {});
    }
    const reply = text
      ? await makeReply(`${platform}:${userId}`, text)
      : "حالياً بقدر أقرأ الرسايل النصية بس 🙏 ابعتلي سؤالك كتابةً.";
    await send(platform, userId, reply);
    log(`→ ${platform} ${userId}: ${reply.slice(0, 80)}`);
  } catch (e) {
    log(`خطأ في الرد على ${platform}:${userId}:`, e.message);
  }
}

// ---------- السيرفر ----------
function validSignature(raw, header) {
  if (!CFG.appSecret) return true; // لو مفيش APP_SECRET مش هنتحقق (للتجربة فقط)
  if (!header) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", CFG.appSecret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/webhook") {
    // التحقق من الـ Webhook أول مرة (ميتا بتبعت الطلب ده)
    const ok =
      url.searchParams.get("hub.mode") === "subscribe" &&
      CFG.verifyToken &&
      url.searchParams.get("hub.verify_token") === CFG.verifyToken;
    res.writeHead(ok ? 200 : 403, { "content-type": "text/plain" });
    return res.end(ok ? url.searchParams.get("hub.challenge") : "Forbidden");
  }

  if (req.method === "POST" && url.pathname === "/webhook") {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1e6) req.destroy();
      else chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!validSignature(raw, req.headers["x-hub-signature-256"])) {
        res.writeHead(401);
        return res.end();
      }
      res.writeHead(200); // لازم نرد 200 بسرعة قبل ما نعالج
      res.end("EVENT_RECEIVED");
      try {
        const msgs = extractMessages(JSON.parse(raw.toString("utf8")));
        for (const m of msgs) handleMessage(m);
      } catch (e) {
        log("Bad payload:", e.message);
      }
    });
    return;
  }

  res.writeHead(200, { "content-type": "text/plain" });
  res.end("Bot is running ✅");
});

server.listen(CFG.port, () => {
  log(`Server on :${CFG.port} | Claude: ${CFG.claudeKey ? CFG.model : "OFF (ردود جاهزة)"} | DRY_RUN: ${CFG.dryRun}`);
  if (!CFG.verifyToken) log("تنبيه: VERIFY_TOKEN مش متحدد");
  if (!CFG.appSecret) log("تنبيه: APP_SECRET مش متحدد — التحقق من التوقيع متعطل");
});
