import FormData from "form-data";
import axios from "axios";
import { logger } from "../config/logger";
import { getAuxOpenAIKey } from "./knowledgeBase";

export async function transcribeAudio(buffer: Buffer, mimeType: string, fileName = "audio.ogg"): Promise<string | null> {
  try {
    const apiKey = await getAuxOpenAIKey();
    if (!apiKey) return null;

    const form = new FormData();
    form.append("file", buffer, { filename: fileName, contentType: mimeType });
    form.append("model", "whisper-1");

    const response = await axios.post("https://api.openai.com/v1/audio/transcriptions", form, {
      headers: { Authorization: `Bearer ${apiKey}`, ...form.getHeaders() },
      timeout: 30000,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });

    const text = response.data?.text;
    return typeof text === "string" && text.trim() ? text.trim() : null;
  } catch (err) {
    const detail = axios.isAxiosError(err) ? JSON.stringify(err.response?.data) : String(err);
    logger.error({ detail }, "Falha ao transcrever áudio");
    return null;
  }
}
