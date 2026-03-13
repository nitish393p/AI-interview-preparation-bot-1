const API_BASE_URL = '/api';

type InterviewRequestPayload = {
  position: string;
  description: string;
  experience: number;
  techStack: string;
};

export type InterviewQuestion = {
  question: string;
  answer: string;
};

type InterviewResponse = {
  questions: InterviewQuestion[];
};

type EvaluateAnswerRequest = {
  question: string;
  correctAnswer: string;
  userAnswer: string;
};

export type EvaluateAnswerResponse = {
  ratings: number;
  feedback: string;
};

type ApiErrorResponse = {
  error?: {
    code?: string;
    message?: string;
  };
};

async function handleApiResponse<T>(response: Response): Promise<T> {
  let data: unknown = null;

  try {
    if (response.headers.get("Content-Type")?.includes("application/json")) {
      data = await response.json();
    } else {
      const text = await response.text();
      data = text ? JSON.parse(text) : null;
    }
  } catch {
    // Ignore JSON parse errors; will be handled below.
  }

  if (!response.ok) {
    const apiError = (data as ApiErrorResponse | null)?.error;

    if (response.status === 429) {
      throw new Error(
        apiError?.message ||
          "Quota exceeded. Please wait a moment before trying again."
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        apiError?.message || "Invalid or unauthorized API key configuration."
      );
    }

    if (response.status >= 500) {
      throw new Error(
        apiError?.message ||
          "The AI service is currently unavailable. Please try again later."
      );
    }

    throw new Error(
      apiError?.message || "Failed to generate AI response. Please try again."
    );
  }

  if (data == null) {
    throw new Error("Empty response from AI service. Please try again.");
  }

  return data as T;
}

export async function generateInterviewQuestions(
  payload: InterviewRequestPayload
): Promise<InterviewQuestion[]> {
  try {
    const response = await fetch(`${API_BASE_URL}/generate-interview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = await handleApiResponse<InterviewResponse>(response);

    if (
      !Array.isArray(data.questions) ||
      data.questions.length !== 5 ||
      !data.questions.every(
        (q) => typeof q.question === "string" && typeof q.answer === "string"
      )
    ) {
      throw new Error(
        "AI did not return the expected interview questions format."
      );
    }

    return data.questions;
  } catch (error) {
    if (error instanceof TypeError) {
      console.error("[AI] Failed to reach backend API", error);
      throw new Error(
        "Cannot reach the AI backend. Please make sure `npm run server` is running and try again."
      );
    }

    throw error;
  }
}

export async function evaluateAnswer(
  payload: EvaluateAnswerRequest
): Promise<EvaluateAnswerResponse> {
  try {
    const response = await fetch(`${API_BASE_URL}/evaluate-answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = await handleApiResponse<EvaluateAnswerResponse>(response);

    if (
      typeof data.ratings !== "number" ||
      typeof data.feedback !== "string"
    ) {
      throw new Error(
        "AI did not return the expected evaluation format. Please try again."
      );
    }

    return data;
  } catch (error) {
    if (error instanceof TypeError) {
      console.error("[AI] Failed to reach backend API", error);
      throw new Error(
        "Cannot reach the AI backend. Please make sure `npm run server` is running and try again."
      );
    }

    throw error;
  }
}
