/** A Telegram or Discord call that failed. `status` is the HTTP status (0 = no answer). */
export class ChannelError extends Error {
  constructor(
    readonly channel: 'telegram' | 'discord',
    readonly status: number,
    message: string,
    /** Discord JSON error code (e.g. 50013 Missing Permissions). */
    readonly code?: number,
  ) {
    super(`${channel} ${status}: ${message}`);
    this.name = 'ChannelError';
  }

  /**
   * The token or chat/channel no longer works for posting (revoked token, bot blocked or removed, channel
   * deleted). On Discord a 403 counts when the bot lost access to the channel (50001 Missing Access) or the right
   * to post there (50013 Missing Permissions). Read on a post's failure (notify-push.ts); a failed pin is judged
   * by alerts.ts (pin_permission).
   */
  get disconnected(): boolean {
    if (this.channel === 'telegram') return this.status === 401 || this.status === 403 || /chat not found/i.test(this.message);
    return this.status === 401 || this.status === 404 || (this.status === 403 && (this.code === 50001 || this.code === 50013));
  }
}
