// Asks Claude for a workout and checks it, retrying once with the problems if it's broken.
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

const NUDGE = 'Please call the create_workout tool now with the finished session.';

export async function generateWorkout(prompt: string, ctx: ValidationContext, callClaude: CallClaude): Promise<GenerateResult> {
  const messages: any[] = [{ role: 'user', content: prompt }];
  let nudged = false; // asked once to use the tool after a plain-text answer
  let retried = false; // asked once to fix a workout that failed validation
  let problems: string[] | undefined;
  let attempt = 0;

  while (attempt < 3) {
    attempt++;
    const result = await callClaude(messages);
    const content = result?.content || [];
    const call = content.find((c: any) => c.type === 'tool_use' && c.name === 'create_workout');

    if (!call) {
      console.warn('No tool call on attempt', attempt, 'stop_reason:', result?.stop_reason);
      if (nudged) return { ok: false, error: 'The AI did not return a workout. Try again.', attempts: attempt };
      nudged = true;
      messages.push({ role: 'assistant', content });
      messages.push({ role: 'user', content: NUDGE });
      continue;
    }

    const check = validateWorkout(call.input, ctx);
    if (check.ok) return { ok: true, workout: check.workout, attempts: attempt };

    const errors = check.errors;
    problems = errors;
    console.warn('Invalid workout on attempt', attempt, errors);
    if (retried) break;
    retried = true;
    // Every tool_use block needs a tool_result in the next user turn.
    const toolResults = content
      .filter((c: any) => c.type === 'tool_use')
      .map((c: any) => ({
        type: 'tool_result',
        tool_use_id: c.id,
        is_error: true,
        content: c === call
          ? `The workout was rejected:\n- ${errors.join('\n- ')}\nFix these problems and call create_workout again with the whole corrected session.`
          : 'Unknown tool. Call create_workout.',
      }));
    messages.push({ role: 'assistant', content });
    messages.push({ role: 'user', content: toolResults });
  }
  return { ok: false, error: 'The AI returned a workout that did not make sense. Try again.', attempts: attempt, problems };
}
