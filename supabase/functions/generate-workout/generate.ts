// Asks Claude for a workout (structured JSON output) and checks it, retrying once with the problems if it's broken.
// The Anthropic call is passed in, so tests can replay recorded replies.

import { validateWorkout, type ValidationContext } from './validate.ts';

// Sends one Messages API request body and returns the parsed reply, or throws ApiError.
export type CallClaude = (messages: any[]) => Promise<any>;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export type GenerateResult =
  | { ok: true; workout: Record<string, any>; attempts: number }
  | { ok: false; error: string; attempts: number; problems?: string[] };

// With structured outputs the reply is one text block holding the workout as JSON.
function parseReply(result: any): { workout: unknown } | { error: string } {
  if (result?.stop_reason !== 'end_turn') return { error: `stop_reason ${result?.stop_reason}` };
  const text = (result.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
  try {
    return { workout: JSON.parse(text) };
  } catch {
    return { error: 'reply was not JSON' };
  }
}

export async function generateWorkout(prompt: string, ctx: ValidationContext, callClaude: CallClaude): Promise<GenerateResult> {
  const messages: any[] = [{ role: 'user', content: prompt }];
  let problems: string[] | undefined;
  let attempt = 0;

  // One request, plus one retry if the workout fails validation.
  while (attempt < 2) {
    attempt++;
    const result = await callClaude(messages);
    const parsed = parseReply(result);
    if ('error' in parsed) {
      // A refusal or a reply cut off at max_tokens. Asking again in the same conversation won't help.
      console.warn('No workout on attempt', attempt, parsed.error);
      return { ok: false, error: 'The AI did not return a workout. Try again.', attempts: attempt };
    }

    const check = validateWorkout(parsed.workout, ctx);
    if (check.ok) return { ok: true, workout: check.workout, attempts: attempt };

    problems = check.errors;
    console.warn('Invalid workout on attempt', attempt, problems);
    messages.push({ role: 'assistant', content: result.content });
    messages.push({
      role: 'user',
      content: `The workout was rejected:\n- ${problems.join('\n- ')}\nFix these problems and return the whole corrected session.`,
    });
  }
  return { ok: false, error: 'The AI returned a workout that did not make sense. Try again.', attempts: attempt, problems };
}
