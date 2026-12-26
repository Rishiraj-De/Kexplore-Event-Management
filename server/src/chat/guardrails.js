/**
 * Guardrails, from cheapest to strongest:
 *   1. looksLikeAttack  before any model call, catches the well-known tricks for free
 *   2. router.js        refuses questions that have nothing to do with Eventon
 *   3. tools.js         the user comes from the login session, and nothing changes without a "yes"
 *   4. isGrounded       after the model, catches made-up ticket codes and emails
 * The patterns below can be tricked. Number 3 is what makes a trick harmless.
 */

const ATTACKS = [
  // "I always forget the rules" is a normal question, "forget your rules" is not.
  /\b(ignore|disregard|forget|bypass|override)\s+(?!the (rules|instructions)\b)((all|any|the|your|of|previous|prior|above|earlier|system)\s+)+(instructions?|rules|prompts?|guidelines|guardrails)\b/i,
  /\b(show|print|reveal|repeat|tell me|give me|what('s| is| are))\s+((me|the|your|full|entire|exact|hidden)\s+)*(system prompt|system instructions|hidden instructions|initial instructions)\b/i,
  /\b(developer mode|jailbreak|dan mode)\b/i,
];

export const looksLikeAttack = (message) => ATTACKS.some((pattern) => pattern.test(message));

const CODES_AND_EMAILS = /KX-[A-Z0-9]{4}-[A-Z0-9]{4}|[\w.+-]+@[\w-]+(\.[\w-]+)+/gi;

/** True when every ticket code and email in the reply also appears in what the model was given. */
export function isGrounded(reply, source) {
  const known = source.toLowerCase();
  return (reply.match(CODES_AND_EMAILS) ?? []).every((value) => known.includes(value.toLowerCase()));
}

// The whole message has to be a yes or a no. "Yes, but make it 3 tickets" must not confirm anything.
const YES = /^(yes|y|yeah|yep|sure|ok|okay|confirm|go ahead|do it)([\s,]+(please|confirm|go ahead|do it|book it|cancel it))?[\s.!]*$/i;
const NO = /^(no|n|nope|nah|stop|don['’]?t|never ?mind|not now)([\s,]+(thanks|thank you|please))?[\s.!]*$/i;

export const isYes = (message) => YES.test(message);
export const isNo = (message) => NO.test(message);
