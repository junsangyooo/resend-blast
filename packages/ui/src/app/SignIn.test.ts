import { describe, expect, it } from 'vitest';
import { ApiError } from '@email-blast/api';
import { signInProblem } from './SignIn';

describe('signInProblem', () => {
  it('maps the server answers', () => {
    expect(signInProblem(new ApiError('unauthorized', 'Wrong password', 401))).toBe('wrong');
    expect(signInProblem(new ApiError('rate_limited', 'Too many', 429))).toBe('limited');
    expect(signInProblem(new ApiError('not_configured', 'unset', 503))).toBe('unset');
    expect(signInProblem(new ApiError('network', 'offline', null))).toBe('network');
    expect(signInProblem(new ApiError('forbidden', 'Cross-site', 403))).toBe('network');
  });
});
