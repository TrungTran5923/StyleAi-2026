// StyleAI – Vercel Serverless Function (chạy ở US, tránh lỗi "location not supported")
// Đặt tại: api/tryon.js  -> endpoint: https://<project>.vercel.app/api/tryon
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
    const { image, mimeType = "image/jpeg", style = "minimalist", height = "", weight = "" } = body;
    if (!image) return res.status(400).json({ error: "Thiếu ảnh." });

    // 1) May lại outfit lên ảnh người dùng
    const genPrompt =
      `Re-dress the person in this photo with a complete, fashionable ${style} outfit ` +
      `that flatters their body (height ${height}cm, weight ${weight}kg). ` +
      `Keep the SAME person, face, skin tone, pose and background unchanged. ` +
      `Full body, photorealistic, natural lighting, fashion lookbook quality. Output one image.`;
    const generatedB64 = await geminiEditImage(process.env.GEMINI_API_KEY, image, mimeType, genPrompt);
    if (!generatedB64) return res.status(502).json({ error: "AI chưa tạo được ảnh, thử lại." });

    // 2) Mô tả outfit -> từ khóa (kèm cụm tiếng Anh để tạo ảnh sản phẩm)
    const describePrompt =
      `You are a Vietnamese fashion shopping assistant. Look at this outfit image and list the main ` +
      `clothing & accessory items (max 4). For each item return: "item" (Vietnamese name), ` +
      `"keyword" (Vietnamese Shopee search keyword), "en" (short English description for an image, e.g. "beige oversized blazer"). ` +
      `Return ONLY a valid JSON array, no markdown. Format: [{"item":"...","keyword":"...","en":"..."}]`;
    let items = await geminiDescribe(process.env.GEMINI_API_KEY, generatedB64, "image/png", describePrompt);
    if (!Array.isArray(items) || !items.length) items = [{ item: style, keyword: style + " thời trang", en: style + " fashion" }];
    items = items.slice(0, 4);

    // 3) Gemini tạo ảnh sản phẩm chuẩn cho từng món (song song)
    await Promise.all(items.map(async (it) => {
      try {
        const prompt =
          `Professional e-commerce product photo of ${it.en || it.keyword || it.item}, ` +
          `a single clothing/accessory item only, isolated on a plain pure white background, ` +
          `centered, studio lighting, high detail, no person, no text, no watermark.`;
        const b64 = await geminiTextToImage(process.env.GEMINI_API_KEY, prompt);
        if (b64) it.image = `data:image/png;base64,${b64}`;
      } catch (e) { /* món lỗi ảnh vẫn giữ nút mua */ }
    }));

    return res.status(200).json({ image: `data:image/png;base64,${generatedB64}`, items });
  } catch (err) {
    return res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
}

// Sửa ảnh: ảnh đầu vào + prompt -> ảnh mới
async function geminiEditImage(apiKey, base64Image, mimeType, prompt) {
  const payload = {
    contents: [{ role: "user", parts: [
      { inline_data: { mime_type: mimeType, data: stripDataUrl(base64Image) } },
      { text: prompt },
    ] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  };
  return await callGeminiImage(apiKey, payload);
}

// Tạo ảnh từ văn bản (ảnh sản phẩm)
async function geminiTextToImage(apiKey, prompt) {
  const payload = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  };
  return await callGeminiImage(apiKey, payload);
}

async function callGeminiImage(apiKey, payload) {
  const url = `${GEMINI_BASE}/${GEMINI_IMAGE_MODEL}:generateContent?key=${apiKey}`;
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

function stripDataUrl(s) { return String(s).replace(/^data:[^;]+;base64,/, ""); }
