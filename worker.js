// Cloudflare Worker: Telegram AI Bot (zerosub)
// Токен и внешний API-ключ хранятся в секретах, НЕ в коде.
// Установка секретов:
//   npx wrangler secret put BOT_TOKEN
//   npx wrangler secret put EXTERNAL_API_KEY   (опционально)

const TG_API = "https://api.telegram.org/bot";

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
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
      // Workers AI не распознаёт видео; обрабатываем только подпись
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

// Основной движок: Workers AI (бесплатно, без ключа)
async function askAI(env, prompt) {
  // Если задан внешний ключ — можно переключиться на внешний API
  if (env.EXTERNAL_API_KEY) {
    return await askExternalAPI(env, prompt);
  }

  const response = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
    messages: [
      { role: "system", content: "Ты полезный ассистент. Отвечай на русском языке." },
      { role: "user", content: prompt },
    ],
  });
  return response.response || "Не удалось получить ответ.";
}

// Заглушка для внешнего API (замените на нужный провайдер)
async function askExternalAPI(env, prompt) {
  // Пример для OpenRouter — раскомментируйте и укажите модель
  // const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
  //   method: "POST",
  //   headers: {
  //     "Content-Type": "application/json",
  //     "Authorization": `Bearer ${env.EXTERNAL_API_KEY}`,
  //   },
  //   body: JSON.stringify({
  //     model: "meta-llama/llama-3.1-8b-instruct:free",
  //     messages: [{ role: "user", content: prompt }],
  //   }),
  // });
  // const data = await res.json();
  // return data.choices?.[0]?.message?.content || "Нет ответа";

  return await askAI(env, prompt); // запасной вариант
}

async function askAIWithImage(env, prompt, imageBase64) {
  // Clef 2 — мультимодальная модель Workers AI
  try {
    const response = await env.AI.run("@cf/cloudflare/clef-2", {
      model: "clef-2",
      state: prompt,
      images: [`data:image/jpeg;base64,${imageBase64}`],
      questions: {
        description: {
          type: "noul",
          instructions: "Опиши подробно, что изображено на этом фото.",
        },
      },
    });
    return (
      "Описание изображения: " +
      JSON.stringify(response.answers?.description || response)
    );
  } catch {
    return await askAI(
      env,
      `Пользователь отправил фото. Подпись: ${prompt}. Дай полезный ответ.`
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
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
