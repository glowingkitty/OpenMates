# A new sentence overtakes the running answer

Status: design, not built. Measured on dev on 26 December: a follow-up waited silently for 11.7, 13 and 39 seconds
because the chat queue starts it only after the previous answer is finished, including that answer's searches.

## Decision

A new spoken sentence overtakes; it does not cancel. The running answer loses its sound at once, as today, and
finishes silently as text: saved once, billed once, nothing lost. The new answer starts immediately beside it.
This keeps `video-call.audio.intentional-interruption` ("speaking over an answer grants no execution cancellation").
Only an explicit stop cancels, through the existing owned stop.

## How

1. Reuse the existing second slot (`independent_chat_reply.py`): one atomic reservation bound to user, chat, exact
   message and running task, with its own durable claim, save and billing. There is no second set of such rules.
2. Today that slot takes only questions that need nothing from the running answer, and only from terminals. For a live
   call it also takes a follow-up. Its history then includes the running question and the answer text written so far,
   marked as unfinished. The text comes from memory and is never stored in the clear.
3. The existing active-input decision picks one of three ways for the exact final words:
   - answerable from the conversation and the text so far: overtake;
   - needs a result that is still being worked out: say truthfully within about a second what is still running, stay
     queued as today and answer once the result is there;
   - explicit stop or change of the running work: the existing stop and steer paths.
4. The engine answers the first case itself when the question is simple; its history check accepts exactly this one
   unfinished answer. Otherwise the ordinary worker answers in the same slot.
5. At most one overtaking answer runs beside a foreground answer. A third sentence waits only for the overtaking one.
6. The browser sends the sentence at once and does not hold it until the earlier answer is stored. One measured
   correction spent 6.4 of its 13 seconds there, before the server had it.
7. Anything uncertain (decision missing, slot taken, chat changed) falls back to today's queue.

## Proof before it is switched on

- Tests: one message, one save and one charge for each answer; hang-up, retry, failed save and explicit stop in both
  slots; two calls and two accounts never share a slot; unfinished text never appears in storage or logs.
- Real calls: pasta ideas, then "Which of them is the quickest?" while the first answer is written, spoken, and
  waiting for a search. Target: real answer after about 1 second, at most 3.
