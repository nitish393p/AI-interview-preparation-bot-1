import http from "node:http";
import { config as loadEnv } from "dotenv";
import { GoogleGenAI } from "@google/genai";

// Load environment variables from .env
loadEnv();

const PORT = await findFreePort(parseInt(process.env.PORT || '4000'));

const apiKey = (process.env.GEMINI_API_KEY || "").trim();

if (!apiKey) {
  console.error(
    "[Gemini] GEMINI_API_KEY is not set. Please add it to your environment (server only)."
  );
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey });

function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);

  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });

  res.end(json);
}

function classifyError(error) {
  let status = error?.status ?? error?.response?.status;

  const rawMessage = error?.message ?? "";
  const apiKeyInvalid =
    status === 400 &&
    (/(api key not valid)/i.test(rawMessage) || /API_KEY_INVALID/i.test(rawMessage));

  if (apiKeyInvalid) {
    return {
      httpStatus: 401,
      error: {
        code: "INVALID_API_KEY",
        message:
          "Invalid or unauthorized Gemini API key. Please verify server configuration.",
      },
    };
  }

  if (!status && typeof error?.code === "string") {
    if (
      error.code === "ECONNRESET" ||
      error.code === "ENOTFOUND" ||
      error.code === "ETIMEDOUT"
    ) {
      status = 503;
    }
  }

  const message = error?.message ?? "Unexpected error from AI service.";

  if (status === 429) {
    return {
      httpStatus: 429,
      error: {
        code: "QUOTA_EXCEEDED",
        message:
          "Quota exceeded for the Gemini API. Please wait a moment and try again.",
      },
    };
  }

  if (status === 401 || status === 403) {
    return {
      httpStatus: 401,
      error: {
        code: "INVALID_API_KEY",
        message:
          "Invalid or unauthorized Gemini API key. Please verify server configuration.",
      },
    };
  }

  if (status === 503) {
    return {
      httpStatus: 503,
      error: {
        code: "NETWORK_ERROR",
        message:
          "Network error while communicating with Gemini. Please try again.",
      },
    };
  }

  return {
    httpStatus: 500,
    error: {
      code: "INTERNAL_ERROR",
      message,
    },
  };
}

async function findFreePort(startPort = 4000) {
  for (let port = startPort; port < startPort + 11; port++) {
    try {
      await new Promise((resolve, reject) => {
        const testServer = http.createServer();
        testServer.once('error', (err) => {
          if (err.code !== 'EADDRINUSE') reject(err);
          else resolve(port + 1);
        });
        testServer.once('listening', () => {
          testServer.close();
          resolve(port);
        });
        testServer.listen(port, '127.0.0.1');
      });
      return port;
    } catch {
      continue;
    }
  }
  throw new Error('No available ports found between 4000-4010');
}

function cleanAndParseJsonArray(text) {
  if (!text) {
    const error = new Error("Empty response from AI model");
    error.code = "EMPTY_RESPONSE";
    throw error;
  }

  let cleanText = text.trim();

  cleanText = cleanText.replace(/```(?:json)?/gi, "").replace(/```/g, "");

  const start = cleanText.indexOf("[");
  const end = cleanText.lastIndexOf("]");

  if (start === -1 || end === -1 || end <= start) {
    const error = new Error("No JSON array found in AI response.");
    error.code = "INVALID_JSON";
    throw error;
  }

  cleanText = cleanText.slice(start, end + 1);

  try {
    const parsed = JSON.parse(cleanText);

    if (!Array.isArray(parsed)) {
      const error = new Error("AI response is not a JSON array.");
      error.code = "INVALID_JSON";
      throw error;
    }

    return parsed;
  } catch (err) {
    const error = new Error(
      `Invalid JSON format from AI: ${(err && err.message) || "Unknown error"}`
    );
    error.code = "INVALID_JSON";
    throw error;
  }
}

function cleanAndParseObject(text) {
  if (!text) {
    const error = new Error("Empty response from AI model");
    error.code = "EMPTY_RESPONSE";
    throw error;
  }

  let cleanText = text.trim();

  cleanText = cleanText.replace(/```(?:json)?/gi, "").replace(/```/g, "");

  try {
    const parsed = JSON.parse(cleanText);

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      const error = new Error("AI response is not a JSON object.");
      error.code = "INVALID_JSON";
      throw error;
    }

    return parsed;
  } catch (err) {
    const error = new Error(
      `Invalid JSON format from AI: ${(err && err.message) || "Unknown error"}`
    );
    error.code = "INVALID_JSON";
    throw error;
  }
}

async function callGeminiWithRetry(makeRequest, maxRetries = 4) {
  let attempt = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      return await makeRequest();
    } catch (error) {
      const status =
        error?.status ??
        error?.response?.status ??
        (typeof error?.code === "string" && error.code.startsWith("E")
          ? 503
          : undefined);

      if (status === 429 && attempt < maxRetries) {
        const baseDelayMs = 1000 * Math.pow(2, attempt);
        const jitterMs = Math.floor(Math.random() * 250);
        const delayMs = baseDelayMs + jitterMs;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        attempt += 1;
        continue;
      }

      throw error;
    }
  }
}

async function generateInterviewQuestions(body) {
  const { position, description, experience, techStack } = body || {};

  if (!position || !description || !techStack || experience == null) {
    const error = new Error("Missing required fields for interview generation.");
    error.code = "BAD_REQUEST";
    throw error;
  }

  const prompt = `
You are an expert technical interviewer.

Generate exactly 5 high-quality technical interview questions and detailed answers for the role:
- Position: "${position}"
- Experience: ${experience} years
- Tech stack / technologies: "${techStack}"

The job description is:
"${description}"

STRICT OUTPUT REQUIREMENTS:
- Return ONLY a JSON array (no markdown, no prose, no code fences).
- The array MUST contain exactly 5 objects.
- Each object MUST have exactly these fields:
  - "question": string
  - "answer": string
- Do not include any other fields.
`;

  const result = await callGeminiWithRetry(() =>
    ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      responseMimeType: "application/json",
    })
  );

  const response = result?.response;
  const text = typeof response?.text === "function" ? response.text() : null;

  const parsed = cleanAndParseJsonArray(text);

  if (parsed.length !== 5) {
    const error = new Error(
      "AI did not return exactly 5 interview questions."
    );
    error.code = "INVALID_LENGTH";
    throw error;
  }

  const questions = parsed.map((item, index) => {
    const question = item?.question;
    const answer = item?.answer;

    if (typeof question !== "string" || typeof answer !== "string") {
      const error = new Error(
        `Invalid question structure at index ${index}. Each item must contain 'question' and 'answer' strings.`
      );
      error.code = "INVALID_STRUCTURE";
      throw error;
    }

    return { question, answer };
  });

  return questions;
}

async function evaluateAnswer(body) {
  const { question, correctAnswer, userAnswer } = body || {};

  if (!question || !correctAnswer || !userAnswer) {
    const error = new Error("Missing required fields for answer evaluation.");
    error.code = "BAD_REQUEST";
    throw error;
  }

  const prompt = `
You are an expert technical interviewer evaluating a candidate's response.

Question: "${question}"
Correct Answer: "${correctAnswer}"
Candidate Answer: "${userAnswer}"

Task:
- Compare the candidate's answer with the correct answer.
- Provide a rating from 1 to 10 based on accuracy, completeness and clarity.
- Provide detailed, constructive feedback for improvement.

STRICT OUTPUT REQUIREMENTS:
- Return ONLY a JSON object (no markdown, no prose, no code fences).
- The object MUST have exactly these fields:
  - "ratings": number between 1 and 10
  - "feedback": string
- Do not include any other fields.
`;

  const result = await callGeminiWithRetry(() =>
    ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      responseMimeType: "application/json",
    })
  );

  const response = result?.response;
  const text = typeof response?.text === "function" ? response.text() : null;

  const parsed = cleanAndParseObject(text);

  const ratings = parsed.ratings;
  const feedback = parsed.feedback;

  if (
    typeof ratings !== "number" ||
    ratings < 1 ||
    ratings > 10 ||
    typeof feedback !== "string"
  ) {
    const error = new Error(
      "AI did not return a valid ratings/feedback object."
    );
    error.code = "INVALID_STRUCTURE";
    throw error;
  }

  return { ratings, feedback };
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 404, {
      error: { code: "NOT_FOUND", message: "Route not found." },
    });
    return;
  }

  const url = req.url || "";

  if (url !== "/api/generate-interview" && url !== "/api/evaluate-answer") {
    sendJson(res, 404, {
      error: { code: "NOT_FOUND", message: "Route not found." },
    });
    return;
  }

  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });

  req.on("end", async () => {
    let parsedBody = {};

    if (body) {
      try {
        parsedBody = JSON.parse(body);
      } catch {
        sendJson(res, 400, {
          error: {
            code: "BAD_REQUEST",
            message: "Invalid JSON payload.",
          },
        });
        return;
      }
    }

    try {
      if (url === "/api/generate-interview") {
        const questions = await generateInterviewQuestions(parsedBody);
        sendJson(res, 200, { questions });
      } else if (url === "/api/evaluate-answer") {
        const result = await evaluateAnswer(parsedBody);
        sendJson(res, 200, result);
      }
    } catch (error) {
      console.error("[Gemini] Error:", error);

      if (error.code === "BAD_REQUEST") {
        sendJson(res, 400, {
          error: { code: "BAD_REQUEST", message: error.message },
        });
        return;
      }

      if (
        error.code === "EMPTY_RESPONSE" ||
        error.code === "INVALID_JSON" ||
        error.code === "INVALID_LENGTH" ||
        error.code === "INVALID_STRUCTURE"
      ) {
        sendJson(res, 502, {
          error: {
            code: error.code,
            message:
              error.message ||
              "The AI returned an invalid response. Please try again.",
          },
        });
        return;
      }

      const classified = classifyError(error);
      sendJson(res, classified.httpStatus, { error: classified.error });
    }
  });
});

server.listen(PORT, () => {
  console.log(`[Gemini] Server listening on http://localhost:${PORT}`);
  console.log(`[Gemini] Update your .env VITE_API_BASE_URL=http://localhost:${PORT} if different from 4000, then restart npm run dev`);
});

