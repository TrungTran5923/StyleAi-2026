// StyleAI – Vercel Serverless Function (chạy ở US, tránh lỗi "location not supported")
// Đặt file này tại: api/tryon.js  -> endpoint sẽ là  https://<project>.vercel.app/api/tryon
import crypto from "node:crypto";

const GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image"; // Nano Banana
const GEMINI_TEXT_MODEL = "gemini-2.5-flash";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOW_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const { image, mimeType = "image/jpeg", style = "minimalist", height = "", weight = "", budget = "" } = body;
    if (!image) return res.status(400).json({ error: "Thiếu ảnh." });

    // 1) May lại outfit
    const genPrompt =
      `Re-dress the person in this photo with a complete, fashionable ${style} outfit ` +
      `that flatters their body (height ${height}cm, weight ${weight}kg). ` +
      `Keep the SAME person, face, skin tone, pose and background unchanged. ` +
      `Full body, photorealistic, natural lighting, fashion lookbook quality. Output one image.`;
    const generatedB64 = await geminiEditImage(process.env.GEMINI_API_KEY, image, mimeType, genPrompt);
    if (!generatedB64) return res.status(502).json({ error: "AI chưa tạo được ảnh, thử lại." });

    // 2) Mô tả outfit -> từ khóa
    const describePrompt =
      `You are a Vietnamese fashion shopping assistant. Look at this outfit image and list the main ` +
      `clothing & accessory items. For each, give a short Vietnamese Shopee search keyword. ` +
      `Return ONLY valid JSON array, max 4 items, format: [{"item":"tên món","keyword":"từ khóa shopee"}] . No markdown.`;
    let items = await geminiDescribe(process.env.GEMINI_API_KEY, generatedB64, "image/png", describePrompt);
    if (!Array.isArray(items) || !items.length) items = [{ item: style, keyword: style + " thời trang" }];
    items = items.slice(0, 4);

    // 3) Shopee
    const products = [];
    for (const it of items) {
      try {
        const found = await shopeeSearch(process.env.SHOPEE_APP_ID, process.env.SHOPEE_SECRET, it.keyword);
        if (found) products.push({ ...found, item: it.item, keyword: it.keyword });
      } catch (e) { /* skip */ }
    }

    return res.status(200).json({ image: `data:image/png;base64,${generatedB64}`, items, products });
  } catch (err) {
    return res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
}

async function geminiEditImage(apiKey, base64Image, mimeType, prompt) {
  const url = `${GEMINI_BASE}/${GEMINI_IMAGE_MODEL}:generateContent?key=${apiKey}`;
  const payload = {
    contents: [{ role: "user", parts: [
      { inline_data: { mime_type: mimeType, data: stripDataUrl(base64Image) } },
      { text: prompt },
    ] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  };
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await r.json();
  if (data && data.error) throw new Error("Gemini: " + (data.error.message || JSON.stringify(data.error)));
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  for (const p of parts) {
    if (p.inline_data && p.inline_data.data) return p.inline_data.data;
    if (p.inlineData && p.inlineData.data) return p.inlineData.data;
  }
  return null;
}

async function geminiDescribe(apiKey, base64Image, mimeType, prompt) {
  const url = `${GEMINI_BASE}/${GEMINI_TEXT_MODEL}:generateContent?key=${apiKey}`;
  const payload = {
    contents: [{ role: "user", parts: [
      { inline_data: { mime_type: mimeType, data: stripDataUrl(base64Image) } },
      { text: prompt },
    ] }],
    generationConfig: { temperature: 0.4 },
  };
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await r.json();
  let text = ((data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [])
    .map((p) => p.text || "").join("").trim();
  text = text.replace(/```json/gi, "").replace(/```/g, "").trim();
  try { return JSON.parse(text); } catch (e) { return null; }
}

async function shopeeSearch(appId, secret, keyword) {
  if (!appId || !secret) return null;
  const endpoint = "https://open-api.affiliate.shopee.vn/graphql";
  const query = `{ productOfferV2(keyword:"${escapeGql(keyword)}", limit:1, sortType:2) { nodes { productName priceMin imageUrl offerLink productLink ratingStar } } }`;
  const payload = JSON.stringify({ query });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash("sha256").update(appId + timestamp + payload + secret).digest("hex");
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `SHA256 Credential=${appId}, Timestamp=${timestamp}, Signature=${signature}` },
    body: payload,
  });
  const data = await r.json();
  const node = data && data.data && data.data.productOfferV2 && data.data.productOfferV2.nodes && data.data.productOfferV2.nodes[0];
  if (!node) return null;
  return { name: node.productName, price: node.priceMin, image: node.imageUrl, link: node.offerLink || node.productLink, rating: node.ratingStar };
}

function stripDataUrl(s) { return String(s).replace(/^data:[^;]+;base64,/, ""); }
function escapeGql(s) { return String(s).replace(/"/g, '\\"'); }
