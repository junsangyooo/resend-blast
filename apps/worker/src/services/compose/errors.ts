/** Errors of one-to-one sending that callers (approvals, routes) tell apart. Kept apart from compose.ts so they load alone. */
import type { ApiErrorDetail } from '@email-blast/api';
import { HttpError } from '../../lib/http';

/**
 * The carrier accepted the mail, but something after that failed (the Sent copy, its row, reading it back). The
 * mail went out: nothing may send it again (the draft stays sent, an approval becomes 'sent').
 */
export class SentNotRecorded extends HttpError {
  constructor(
    message = 'Sent, but recording it in the Sent folder failed',
    code: 'sent_unrecorded' | 'send_unconfirmed' = 'sent_unrecorded',
    status: 500 | 504 = 500,
    detail?: ApiErrorDetail,
  ) {
    super(code, message, status, undefined, detail);
  }
}

/**
 * The carrier did not answer within its time limit: the mail may have gone out. Handled like SentNotRecorded (the
 * draft stays sent, the idempotency key is spent for its 7 days, an approval becomes 'sent'): it is never sent again
 * by a retry. The screens say unconfirmed (504 send_unconfirmed): check Sent and the recipient.
 */
export class SendUnconfirmed extends SentNotRecorded {
  /** `edited`: a repeat whose mail differs from the one the key went out with (its edits were not sent). */
  constructor(edited = false) {
    super(
      'The carrier did not answer in time: the mail may have gone out. Check Sent and the recipient before writing it again',
      'send_unconfirmed',
      504,
      edited ? { edited: true } : undefined,
    );
  }
}
