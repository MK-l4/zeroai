// Cloudflare Worker: Telegram AI Bot (zerosub)
// Секреты: npx wrangler secret put BOT_TOKEN
// Привязка AI в wrangler.toml: [ai] binding = "AI"

const TG_API = "https://api.telegram.org/bot";

export default {
  async fetch(request, env) {
    // Health-check для проверки в браузере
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
      // /start
      if (message.text === "/start") {
        await sendMessage(botToken, chatId, "Привет! Отправь текст — пришлю ответ файлом. Отправь фото или видео — опишу.");
        return new Response("OK", { status: 200 });
      }

      // 1. Текст → ИИ отвечает → отправляем файл
      if (message.text) {
        const answer = await askAI(env, message.text);
        const fileContent = `Вопрос: ${message.text}\n\nОтвет:\n${answer}`;
        await sendDocument(botToken, chatId, fileContent, "answer.txt");
        return new Response("OK", { status: 200 });
      }

      // 2. Фото → описание → текст (без файла)
      if (message.photo && message.photo.length > 0) {
        const largest = message.photo[message.photo.length - 1];
        const caption = message.caption || "Опиши это изображение подробно";
        const imageUrl = await getFileUrl(botToken, largest.file_id);
        const imageBase64 = await downloadAsBase64(imageUrl);
        const description = await askAIWithImage(env, caption, imageBase64);
        await sendMessage(botToken, chatId, description);
        return new Response("OK", { status: 200 });
      }

      // 3. Видео → описание (без файла)
      if (message.video) {
        const caption = message.caption || "";
        const prompt = caption
          ? `Пользователь отправил видео с подписью: "${caption}". Опиши, что это может быть за видео, и дай полезный ответ.`
          : "Пользователь отправил видео без описания. Дай общие рекомендации по описанию видео.";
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

// ============ ИИ ============

async function askAI(env, prompt) {
  try {
    // Замена упразднённой llama-3.2-3b-instruct на llama-3.3-70b-instruct-fp8-fast
    const response = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        { role: "system", content: "Ты полезный ассистент. Отвечай на русском языке." },
        { role: "user", content: prompt },
      ],
    });
    return response.response || "Не удалось получить ответ.";
  } catch (e) {
    console.error("AI error:", e);
    return "Ошибка ИИ: " + (e.message || String(e));
  }
}

// Для изображений: замена упразднённой llava-1.5-7b-hf на moondream3.1-9B-A2B
async function askAIWithImage(env, prompt, imageBase64) {
  try {
    // Декодируем base64 в Uint8Array для передачи в модель
    const binaryString = atob(imageBase64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const response = await env.AI.run("@cf/moondream/moondream3.1-9B-A2B", {
      image: [...bytes],
      prompt: prompt,
      max_tokens: 512,
    });
    return response.description || response.response || "Не удалось описать изображение.";
  } catch (e) {
    console.error("Vision error:", e);
    // Откат: текстовый ответ на основе подписи
    return await askAI(
      env,
      `Пользователь отправил фото. Подпись: ${prompt}. Дай полезный ответ. (Модель описания изображений временно недоступна.)`
    );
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
