import { describe, expect, it } from 'vitest';
import { describeFailure } from './failure';

describe('recipient failures', () => {
  it('names common SMTP answers and keeps the codes', () => {
    expect(describeFailure('Recipient address rejected: mailbox unavailable (550 5.1.1)')).toMatchObject({ kind: 'no_address', code: '550 5.1.1' });
    expect(describeFailure('552-5.2.2 The email account that you tried to reach is over quota')).toMatchObject({ kind: 'mailbox_full', code: '552 5.2.2' });
    expect(describeFailure('550 5.7.1 Message rejected due to local policy')).toMatchObject({ kind: 'policy' });
    expect(describeFailure('421 4.7.0 Try again later')).toMatchObject({ kind: 'temporary', code: '421 4.7.0' });
    expect(describeFailure('550 5.1.2 Bad destination system address')).toMatchObject({ kind: 'no_domain' });
    expect(describeFailure('451 Temporary local problem')).toMatchObject({ kind: 'temporary', code: '451' });
  });
  it('maps the queue codes and leaves the rest as it came', () => {
    expect(describeFailure('network')).toMatchObject({ kind: 'network', code: null });
    expect(describeFailure('timeout')).toMatchObject({ kind: 'timeout', code: null });
    expect(describeFailure('validation_error')).toEqual({ kind: null, code: null, raw: 'validation_error' });
  });
});
