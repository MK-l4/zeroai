// Cloudflare Worker: Telegram AI Bot (zerosub)
// Секреты: npx wrangler secret put BOT_TOKEN
// Привязка AI: [ai] binding = "AI"

const TG_API = "https://api.telegram.org/bot";

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      return new Response("OK", { status: 200 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("OK", { status: 200 });
    }

    const message = update.message;
    if (!message) return new Response("OK", { status: 200 });

    const chatId = message.chat.id;
    const botToken = env.BOT_TOKEN;

    try {
      if (message.text === "/start") {
        await sendMessage(botToken, chatId, "Привет! Отправь текст — отвечу. Короткие вопросы отвечу сразу, на длинные пришлю файл. Фото опишу.");
        return new Response("OK", { status: 200 });
      }

      // 1. Текст
      if (message.text) {
        await sendHourglass(botToken, chatId);
        const answer = await askAI(env, message.text);

        if (message.text.trim().length <= 15) {
          await sendMessage(botToken, chatId, answer);
        } else {
          await sendDocument(botToken, chatId, answer, "answer.txt");
        }
        return new Response("OK", { status: 200 });
      }

      // 2. Фото
      if (message.photo && message.photo.length > 0) {
        await sendHourglass(botToken, chatId);
        const largest = message.photo[message.photo.length - 1];
        const caption = message.caption || "Опиши это изображение подробно";
        const imageUrl = await getFileUrl(botToken, largest.file_id);
        const imageBase64 = await downloadAsBase64(imageUrl);
        const description = await askAIWithImage(env, caption, imageBase64);
        await sendMessage(botToken, chatId, description);
        return new Response("OK", { status: 200 });
      }

      // 3. Видео
      if (message.video) {
        await sendHourglass(botToken, chatId);
        const caption = message.caption || "";
        const prompt = caption
          ? `Пользователь отправил видео с подписью: "${caption}". Дай полезный ответ.`
          : "Пользователь отправил видео без описания. Скажи, что видео получено, но распознавание видео пока недоступно.";
        const description = await askAI(env, prompt);
        await sendMessage(botToken, chatId, description);
        return new Response("OK", { status: 200 });
      }

      await sendMessage(botToken, chatId, "Поддерживаются: текст, фото, видео.");
      return new Response("OK", { status: 200 });
    } catch (err) {
      console.error("Error:", err);
      await sendMessage(botToken, chatId, "Произошла ошибка, попробуйте позже.");
      return new Response("OK", { status: 200 });
    }
  },
};

// ============ Анимация "песочные часы" ============
// Вставьте сюда file_id вашей GIF-анимации с песочными часами (если есть)
const HOURGLASS_FILE_ID = "";

async function sendHourglass(token, chatId) {
  if (HOURGLASS_FILE_ID) {
    await fetch(`${TG_API}${token}/sendAnimation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, animation: HOURGLASS_FILE_ID }),
    });
  } else {
    await fetch(`${TG_API}${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: "⏳" }),
    });
  }
}

// ============ ИИ ============

// Универсальное извлечение текста из ответа разных моделей
function extractText(res) {
  if (!res) return "";
  // Gemma / Llama / Qwen / Mistral: { response: "..." }
  if (typeof res.response === "string" && res.response.trim()) {
    return res.response;
  }
  // gpt-oss / OpenAI-совместимый формат: { choices: [{ message: { content: "..." } }] }
  if (res.choices && res.choices[0] && res.choices[0].message) {
    const c = res.choices[0].message.content;
    if (typeof c === "string" && c.trim()) return c;
  }
  // Responses-style: { output_text: "..." }
  if (typeof res.output_text === "string" && res.output_text.trim()) {
    return res.output_text;
  }
  // output array
  if (Array.isArray(res.output)) {
    for (const item of res.output) {
      if (item.content && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part.text && part.text.trim()) return part.text;
        }
      }
    }
  }
  // Fallback: stringify (последний резерв)
  try {
    return JSON.stringify(res);
  } catch {
    return "";
  }
}

async function askAI(env, prompt) {
  try {
    // Gemma 4 26B A4B: бесплатная, поддерживает изображения, контекст 256K [citation:6]
    const response = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
      messages: [
        { role: "system", content: "Ты полезный ассистент. Отвечай на русском языке, кратко и по делу." },
        { role: "user", content: prompt },
      ],
    });
    const text = extractText(response);
    return text || "Не удалось получить ответ.";
  } catch (e) {
    console.error("AI error:", e);
    return "Ошибка ИИ: " + (e.message || String(e));
  }
}

async function askAIWithImage(env, prompt, imageBase64) {
  try {
    const response = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
          ],
        },
      ],
    });
    const text = extractText(response);
    return text || "Не удалось описать изображение.";
  } catch (e) {
    console.error("Vision error:", e);
    return await askAI(env, `Пользователь отправил фото. Подпись: ${prompt}. Дай полезный ответ.`);
  }
}

// ============ Telegram API ============

async function sendMessage(token, chatId, text) {
  await fetch(`${TG_API}${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4096) }),
  });
}

async function sendDocument(token, chatId, content, filename) {
  const formData = new FormData();
  formData.append("chat_id", String(chatId));
  formData.append("document", new Blob([content], { type: "text/plain" }), filename);
  await fetch(`${TG_API}${token}/sendDocument`, {
    method: "POST",
    body: formData,
  });
}

async function getFileUrl(token, fileId) {
  const res = await fetch(`${TG_API}${token}/getFile?file_id=${fileId}`);
  const data = await res.json();
  return `https://api.telegram.org/file/bot${token}/${data.result.file_path}`;
}

async function downloadAsBase64(url) {
  const res = await fetch(url);
  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
