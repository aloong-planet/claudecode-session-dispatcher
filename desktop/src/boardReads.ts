// When the window reads the board it shows (session-workspace-task-board::US-005/AC-07; ADR-0014): once as it starts to show it,
// and once for all the messages for that board that came since the last read began. A read waits while cards of the
// last one are in flight, so that the board plays its reads in the order it made them.

export class BoardReads {
  private readonly read: () => Promise<void>;
  private wanted = true;
  private reading = false;
  private held = false;
  private stopped = false;

  /** `read` reads the board and shows what it found; it does not reject. */
  constructor(read: () => Promise<void>) {
    this.read = read;
  }

  /** Makes the first read. */
  start(): void {
    this.pump();
  }

  /** A message for the board: one more read, after the one under way and after the cards in flight land. */
  message(): void {
    this.wanted = true;
    this.pump();
  }

  /** Cards are in flight: no read starts until `release`. */
  hold(): void {
    this.held = true;
  }

  /** The cards have landed. */
  release(): void {
    this.held = false;
    this.pump();
  }

  /** The board is no longer shown: no read starts any more. */
  stop(): void {
    this.stopped = true;
  }

  private pump(): void {
    if (this.stopped || this.reading || this.held || !this.wanted) return;
    this.wanted = false;
    this.reading = true;
    void this.read().finally(() => {
      this.reading = false;
      this.pump();
    });
  }
}
